#!/usr/bin/env bash
set -euo pipefail

APT_ETC_DIR="${APT_ETC_DIR:-/etc/apt}"
APT_STEP_TIMEOUT_SECONDS="${APT_STEP_TIMEOUT_SECONDS:-480}"
if ! [[ "$APT_STEP_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "APT_STEP_TIMEOUT_SECONDS must be a positive integer, got: ${APT_STEP_TIMEOUT_SECONDS}" >&2
  exit 1
fi

APT_STEP_DEADLINE_EPOCH=$(($(date +%s) + APT_STEP_TIMEOUT_SECONDS))
export APT_STEP_DEADLINE_EPOCH APT_STEP_TIMEOUT_SECONDS

bash scripts/github/prepare-apt.sh

# Keep each install attempt bounded inside the 480s total step cap so the worst
# case fits strictly under the smallest pinned job limit (smoke: 10 minutes),
# while leaving headroom above the 180s cap that killed slow mirror downloads.
APT_GET_INSTALL_TIMEOUT_SECONDS="${APT_GET_INSTALL_TIMEOUT_SECONDS:-240}"
if ! [[ "$APT_GET_INSTALL_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "APT_GET_INSTALL_TIMEOUT_SECONDS must be a positive integer, got: ${APT_GET_INSTALL_TIMEOUT_SECONDS}" >&2
  exit 1
fi

active_apt_source() {
  local kind uri sanitized_uri
  if [ -f "$APT_ETC_DIR/.core-ci-apt-source" ] && IFS=$'\t' read -r kind uri <"$APT_ETC_DIR/.core-ci-apt-source"; then
    sanitized_uri=$(printf '%s' "$uri" | sed -E 's|(https?://)[^/@]+@|\1|g')
    if [ "$kind" = "fallback" ]; then
      printf 'runner image mirror (%s)' "$sanitized_uri"
    else
      printf 'official Ubuntu archive (%s)' "$sanitized_uri"
    fi
    return 0
  fi
  printf 'official Ubuntu archive (https://archive.ubuntu.com/ubuntu)'
}

attempt_timeout=""
budget_exhausted=0
last_install_status=0

resolve_install_timeout() {
  local now remaining max_attempt
  now=$(date +%s)
  remaining=$((APT_STEP_DEADLINE_EPOCH - now))
  max_attempt=$((remaining - 10))
  if [ "$max_attempt" -lt 1 ]; then
    echo "apt-get install (canvas) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted using $(active_apt_source)" >&2
    budget_exhausted=1
    return 124
  fi
  if [ "$APT_GET_INSTALL_TIMEOUT_SECONDS" -lt "$max_attempt" ]; then
    attempt_timeout="$APT_GET_INSTALL_TIMEOUT_SECONDS"
  else
    attempt_timeout="$max_attempt"
  fi
}

canvas_packages=(
  libpixman-1-dev
  libcairo2-dev
  libpango1.0-dev
  libjpeg-dev
  libgif-dev
  librsvg2-dev
)

bounded_apt_install() {
  if ! resolve_install_timeout; then
    last_install_status=124
    return 124
  fi
  if sudo timeout --kill-after=10s "${attempt_timeout}s" \
    apt-get install -y "${canvas_packages[@]}"; then
    last_install_status=0
    return 0
  else
    last_install_status=$?
    return "$last_install_status"
  fi
}

if ! bounded_apt_install; then
  first_status=$last_install_status
  if [ "$budget_exhausted" -eq 1 ]; then
    exit "$first_status"
  fi
  remaining=$((APT_STEP_DEADLINE_EPOCH - $(date +%s)))
  if [ "$remaining" -le 15 ]; then
    echo "apt-get install (canvas) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS}s) exhausted using $(active_apt_source) (exit ${first_status})" >&2
    exit "$first_status"
  fi
  echo "apt-get install (canvas) failed or timed out after ${APT_GET_INSTALL_TIMEOUT_SECONDS}s using $(active_apt_source); refreshing apt index and retrying once"
  sleep 5
  bash scripts/github/prepare-apt.sh
  if ! bounded_apt_install; then
    second_status=$last_install_status
    if [ "$budget_exhausted" -eq 0 ]; then
      echo "apt-get install (canvas) failed after index refresh retry using $(active_apt_source) (exit ${second_status})" >&2
    fi
    exit "$second_status"
  fi
fi
