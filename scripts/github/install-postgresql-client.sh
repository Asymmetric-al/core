#!/usr/bin/env bash
set -euo pipefail

export LC_ALL=C
extra_packages=("$@")

source "$(dirname "${BASH_SOURCE[0]}")/apt-own-processes.sh"

APT_ETC_DIR="${APT_ETC_DIR:-/etc/apt}"
APT_MONOTONIC_CLOCK_FILE="${APT_MONOTONIC_CLOCK_FILE:-/proc/uptime}"
APT_STEP_TIMEOUT_SECONDS="${APT_STEP_TIMEOUT_SECONDS:-480}"
if ! [[ "$APT_STEP_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] || [ "${#APT_STEP_TIMEOUT_SECONDS}" -gt 4 ] || [ "$APT_STEP_TIMEOUT_SECONDS" -gt 3600 ]; then
  echo "APT_STEP_TIMEOUT_SECONDS must be a positive integer <= 3600, got: ${APT_STEP_TIMEOUT_SECONDS}" >&2
  exit 1
fi

monotonic_seconds() {
  local uptime_secs=""
  if [ ! -r "$APT_MONOTONIC_CLOCK_FILE" ]; then
    echo "Cannot read monotonic clock file: ${APT_MONOTONIC_CLOCK_FILE}" >&2
    return 1
  fi
  IFS='. ' read -r uptime_secs _ <"$APT_MONOTONIC_CLOCK_FILE" || true
  if ! [[ "$uptime_secs" =~ ^[0-9]+$ ]] || [ "${#uptime_secs}" -gt 10 ]; then
    echo "Invalid monotonic clock reading from ${APT_MONOTONIC_CLOCK_FILE}" >&2
    return 1
  fi
  printf '%s\n' "$uptime_secs"
}

start_now=$(monotonic_seconds)
APT_STEP_DEADLINE_SECONDS=$((start_now + APT_STEP_TIMEOUT_SECONDS))
export APT_STEP_DEADLINE_SECONDS APT_STEP_TIMEOUT_SECONDS APT_MONOTONIC_CLOCK_FILE

probe_client() {
  local now remaining status=0
  now=$(monotonic_seconds) || exit 1
  remaining=$((APT_STEP_DEADLINE_SECONDS - now))
  if [ "$remaining" -gt 10 ]; then
    remaining=10
  fi
  if [ "$remaining" -gt 0 ]; then
    # Stop the whole read-only probe group, including the version checker's child.
    timeout --signal=KILL "${remaining}s" "$@" >/dev/null 2>&1 || status=$?
    now=$(monotonic_seconds) || exit 1
    if [ "$now" -lt "$APT_STEP_DEADLINE_SECONDS" ]; then
      return "$status"
    fi
  fi
  echo "PostgreSQL client check stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted" >&2
  exit 124
}

if [ "${#extra_packages[@]}" -eq 0 ] && probe_client pg_dump --version && probe_client node --input-type=module -e '
  import { requirePsqlHonoursRequireAuth } from "./scripts/lib/psql.mjs";
  requirePsqlHonoursRequireAuth({ psqlBin: "psql" });
'; then
  echo "Using the installed PostgreSQL client."
  exit 0
fi

format_source_origin() {
  local uri="$1"
  printf '%s' "$uri" | sed -E 's|^(https?://)([^/@]+@)?([^/:?#]+).*|\1\3|'
}

install_stdout=""
install_stderr=""
trap 'rm -f "$install_stdout" "$install_stderr"' EXIT
install_stdout=$(mktemp)
install_stderr=$(mktemp)

APT_PRESERVE_ACTIVE_SOURCE=0 bash scripts/github/prepare-apt.sh

APT_GET_INSTALL_TIMEOUT_SECONDS="${APT_GET_INSTALL_TIMEOUT_SECONDS:-240}"
if ! [[ "$APT_GET_INSTALL_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] || [ "${#APT_GET_INSTALL_TIMEOUT_SECONDS}" -gt 4 ] || [ "$APT_GET_INSTALL_TIMEOUT_SECONDS" -gt 3600 ]; then
  echo "APT_GET_INSTALL_TIMEOUT_SECONDS must be a positive integer <= 3600, got: ${APT_GET_INSTALL_TIMEOUT_SECONDS}" >&2
  exit 1
fi

active_apt_source() {
  local kind uri origin
  if [ -f "$APT_ETC_DIR/.core-ci-apt-source" ] && IFS=$'\t' read -r kind uri <"$APT_ETC_DIR/.core-ci-apt-source"; then
    origin=$(format_source_origin "$uri")
    if [ "$kind" = "fallback" ]; then
      printf 'runner image mirror (%s)' "$origin"
    else
      printf 'official Ubuntu archive (%s)' "$origin"
    fi
    return 0
  fi
  printf 'official Ubuntu archive (https://archive.ubuntu.com)'
}

attempt_timeout=""
budget_exhausted=0
clock_error=0
last_install_status=0

resolve_install_timeout() {
  local now remaining max_attempt
  if ! now=$(monotonic_seconds); then
    clock_error=1
    return 1
  fi
  remaining=$((APT_STEP_DEADLINE_SECONDS - now))
  max_attempt=$((remaining - 10))
  if [ "$max_attempt" -lt 1 ]; then
    echo "apt-get install (postgresql-client) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted using $(active_apt_source)" >&2
    budget_exhausted=1
    return 124
  fi
  if [ "$APT_GET_INSTALL_TIMEOUT_SECONDS" -lt "$max_attempt" ]; then
    attempt_timeout="$APT_GET_INSTALL_TIMEOUT_SECONDS"
  else
    attempt_timeout="$max_attempt"
  fi
}

bounded_apt_install() {
  if ! resolve_install_timeout; then
    if [ "$clock_error" -eq 1 ]; then
      last_install_status=1
      return 1
    fi
    last_install_status=124
    return 124
  fi
  if apt_run_recorded sudo timeout --kill-after=10s "${attempt_timeout}s" \
    apt-get install -y postgresql-client "${extra_packages[@]}" >"$install_stdout" 2>"$install_stderr"; then
    cat "$install_stdout"
    cat "$install_stderr" >&2
    last_install_status=0
    return 0
  else
    last_install_status=$?
    cat "$install_stdout"
    cat "$install_stderr" >&2
    return "$last_install_status"
  fi
}

if ! bounded_apt_install; then
  first_status=$last_install_status
  if [ "$clock_error" -eq 1 ]; then
    exit 1
  fi
  if [ "$budget_exhausted" -eq 1 ]; then
    exit "$first_status"
  fi
  apt_end_own_processes "apt-get install (postgresql-client)" || exit "$first_status"
  if ! now=$(monotonic_seconds); then
    exit 1
  fi
  remaining=$((APT_STEP_DEADLINE_SECONDS - now))
  if [ "$remaining" -le 15 ]; then
    echo "apt-get install (postgresql-client) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted using $(active_apt_source) (exit ${first_status})" >&2
    exit "$first_status"
  fi

  need_repair=0
  if [ "$apt_own_ended" -eq 1 ] || [ "$first_status" -eq 124 ] || [ "$first_status" -eq 137 ] || [ "$first_status" -ge 128 ]; then
    need_repair=1
  elif grep -Eq '(dpkg was interrupted|dpkg: error|Sub-process /usr/bin/dpkg|Unpacking |Setting up |half-installed|unconfigured)' "$install_stdout" "$install_stderr"; then
    need_repair=1
  fi

  dpkg_repair_status=0
  if [ "$need_repair" -eq 1 ]; then
    if ! resolve_install_timeout; then
      if [ "$clock_error" -eq 1 ]; then
        exit 1
      fi
      exit 124
    fi
    if apt_run_recorded sudo env DEBIAN_FRONTEND=noninteractive LC_ALL=C timeout --kill-after=10s "${attempt_timeout}s" dpkg --configure -a; then
      dpkg_repair_status=0
    else
      dpkg_repair_status=$?
    fi
    if ! now=$(monotonic_seconds); then
      exit 1
    fi
    remaining=$((APT_STEP_DEADLINE_SECONDS - now))
    if [ "$remaining" -le 15 ]; then
      if [ "$dpkg_repair_status" -ne 0 ]; then
        echo "apt-get install (postgresql-client) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted after interrupted package state repair (dpkg --configure -a exit ${dpkg_repair_status}) using $(active_apt_source)" >&2
        exit "$dpkg_repair_status"
      fi
      echo "apt-get install (postgresql-client) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted after package repair using $(active_apt_source) (exit ${first_status})" >&2
      exit "$first_status"
    fi
    if [ "$dpkg_repair_status" -ne 0 ]; then
      echo "apt-get install (postgresql-client) failed or timed out after ${APT_GET_INSTALL_TIMEOUT_SECONDS}s using $(active_apt_source); dpkg --configure -a exited ${dpkg_repair_status}, refreshing apt index and attempting apt-get install -f before retrying once"
    else
      echo "apt-get install (postgresql-client) failed or timed out after ${APT_GET_INSTALL_TIMEOUT_SECONDS}s using $(active_apt_source); repaired interrupted package state (dpkg --configure -a), refreshing apt index and retrying once"
    fi
  else
    echo "apt-get install (postgresql-client) failed or timed out after ${APT_GET_INSTALL_TIMEOUT_SECONDS}s using $(active_apt_source); refreshing apt index and retrying once"
  fi

  sleep 5
  APT_PRESERVE_ACTIVE_SOURCE=1
  APT_PREFER_IMAGE_MIRROR=1
  export APT_PRESERVE_ACTIVE_SOURCE APT_PREFER_IMAGE_MIRROR
  refresh_status=0
  bash scripts/github/prepare-apt.sh || refresh_status=$?
  if [ "$refresh_status" -ne 0 ]; then
    echo "apt-get install (postgresql-client): apt index refresh failed (exit ${refresh_status}) using $(active_apt_source); retrying once on the current index" >&2
  fi

  if [ "$need_repair" -eq 1 ]; then
    if ! resolve_install_timeout; then
      if [ "$clock_error" -eq 1 ]; then
        exit 1
      fi
      exit "$first_status"
    fi
    repair_status=0
    if apt_run_recorded sudo env DEBIAN_FRONTEND=noninteractive LC_ALL=C timeout --kill-after=10s "${attempt_timeout}s" apt-get install -f -y; then
      repair_status=0
    else
      repair_status=$?
    fi
    if [ "$repair_status" -ne 0 ]; then
      if [ "$dpkg_repair_status" -ne 0 ]; then
        echo "apt-get install (postgresql-client): interrupted package state repair failed (dpkg --configure -a exit ${dpkg_repair_status}; apt-get install -f exit ${repair_status}) using $(active_apt_source); making the second install anyway" >&2
      else
        echo "apt-get install (postgresql-client): interrupted package state repair (apt-get install -f) failed using $(active_apt_source) (exit ${repair_status}); making the second install anyway" >&2
      fi
    fi
  fi

  apt_end_own_processes "apt-get install (postgresql-client)" || exit "$first_status"
  if ! bounded_apt_install; then
    second_status=$last_install_status
    if [ "$clock_error" -eq 1 ]; then
      exit 1
    fi
    if [ "$budget_exhausted" -eq 1 ]; then
      exit "$first_status"
    fi
    echo "apt-get install (postgresql-client) failed after index refresh retry using $(active_apt_source) (exit ${second_status})" >&2
    exit "$second_status"
  fi
fi
