#!/usr/bin/env bash
set -euo pipefail

APT_ETC_DIR="${APT_ETC_DIR:-/etc/apt}"
OFFICIAL_ARCHIVE_URI="https://archive.ubuntu.com/ubuntu"
IMAGE_SOURCES_DIR="$APT_ETC_DIR/.core-ci-image-sources"
ACTIVE_SOURCE_FILE="$APT_ETC_DIR/.core-ci-apt-source"

# GitHub-hosted Ubuntu runners include Microsoft apt feeds that are unrelated
# to this repo's build but can fail `apt-get update` when their signed metadata
# is temporarily malformed. Disable only those preinstalled feeds before
# installing Ubuntu packages needed by CI.
for source_file in \
  "$APT_ETC_DIR/sources.list" \
  "$APT_ETC_DIR"/sources.list.d/*.list \
  "$APT_ETC_DIR"/sources.list.d/*.sources; do
  if [ ! -f "$source_file" ]; then
    continue
  fi

  if grep -q "packages.microsoft.com" "$source_file"; then
    if [[ "$source_file" == *.sources ]]; then
      sudo mv "$source_file" "${source_file}.disabled-by-core-ci"
    else
      sudo sed -i \
        -e "s|^[[:space:]]*deb |# disabled by core CI apt prep: deb |" \
        -e "s|^[[:space:]]*deb-src |# disabled by core CI apt prep: deb-src |" \
        "$source_file"
    fi
  fi
done

# Preserve the runner image's untouched (Microsoft-disabled) Ubuntu source files
# once so an official archive outage can fall back to the mirror the image
# shipped with, even across repeated calls in the same job.
if [ ! -d "$IMAGE_SOURCES_DIR" ]; then
  sudo mkdir -p "$IMAGE_SOURCES_DIR/sources.list.d"
  for source_file in "$APT_ETC_DIR/apt-mirrors.txt" "$APT_ETC_DIR/sources.list"; do
    if [ -f "$source_file" ]; then
      sudo cp "$source_file" "$IMAGE_SOURCES_DIR/$(basename "$source_file")"
    fi
  done
  for source_file in \
    "$APT_ETC_DIR"/sources.list.d/*.list \
    "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ -f "$source_file" ]; then
      sudo cp "$source_file" "$IMAGE_SOURCES_DIR/sources.list.d/$(basename "$source_file")"
    fi
  done
fi

# If an earlier run switched to the runner image mirror, restore the saved
# pre-rewrite Ubuntu files before normalizing so the official HTTPS archive
# remains the first choice on every refresh.
if [ -f "$ACTIVE_SOURCE_FILE" ] && grep -q $'^fallback\t' "$ACTIVE_SOURCE_FILE"; then
  for saved_file in "$IMAGE_SOURCES_DIR/apt-mirrors.txt" "$IMAGE_SOURCES_DIR/sources.list"; do
    if [ -f "$saved_file" ]; then
      sudo cp "$saved_file" "$APT_ETC_DIR/$(basename "$saved_file")"
    fi
  done
  for saved_file in \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.list \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.sources; do
    if [ -f "$saved_file" ]; then
      sudo cp "$saved_file" "$APT_ETC_DIR/sources.list.d/$(basename "$saved_file")"
    fi
  done
fi

extract_uris_from_file() {
  local file="$1"
  local format="$2"
  awk -v format="$format" '
    function emit(token) {
      if (token ~ /^https?:\/\// || token ~ /^mirror\+file:/)
        print token
    }
    function scan_values(value, all, token) {
      while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
        token = substr(value, 1, RLENGTH)
        value = substr(value, RLENGTH + 1)
        sub(/^[[:space:]]*/, "", token)
        if (token ~ /^#/) return
        emit(token)
        if (!all) return
      }
    }
    {
      line = $0
      if (format == "deb822") {
        if (line ~ /^[^[:space:]#][^:]*:/) {
          match(line, /^[^:]*:/)
          prefix = substr(line, 1, RLENGTH)
          in_uris = (tolower(prefix) == "uris:")
          if (in_uris)
            scan_values(substr(line, RLENGTH + 1), 1)
        } else if (line ~ /^[[:space:]]*$/) {
          in_uris = 0
        } else if (in_uris && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_values(line, 1)
        }
      } else if (format == "mirror") {
        scan_values(line, 0)
      } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
        scan_values(substr(line, RLENGTH + 1), 0)
      }
    }
  ' "$file"
}

is_safe_mirror_uri() {
  local uri="$1"
  local uri_re='^https?://[A-Za-z0-9._~:/?%+-]+$'
  local official_re='^https?://(archive|security)\.ubuntu\.com(/|$)'
  [[ "$uri" =~ $uri_re ]] || return 1
  if [[ "$uri" =~ $official_re ]]; then
    return 1
  fi
  return 0
}

discover_image_mirror() {
  local uses_mirror_file=0
  local saved_file format uri
  for saved_file in \
    "$IMAGE_SOURCES_DIR/sources.list" \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.list \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.sources; do
    if [ ! -f "$saved_file" ]; then
      continue
    fi
    format=list
    if [[ "$saved_file" == *.sources ]]; then
      format=deb822
    fi
    while IFS= read -r uri; do
      if [ "$uri" = "mirror+file:/etc/apt/apt-mirrors.txt" ] || [ "$uri" = "mirror+file:${APT_ETC_DIR}/apt-mirrors.txt" ]; then
        uses_mirror_file=1
      fi
    done < <(extract_uris_from_file "$saved_file" "$format")
  done

  if [ "$uses_mirror_file" -eq 1 ] && [ -f "$IMAGE_SOURCES_DIR/apt-mirrors.txt" ]; then
    while IFS= read -r uri; do
      if is_safe_mirror_uri "$uri"; then
        printf '%s\n' "$uri"
        return 0
      fi
    done < <(extract_uris_from_file "$IMAGE_SOURCES_DIR/apt-mirrors.txt" mirror)
  fi

  for saved_file in \
    "$IMAGE_SOURCES_DIR/apt-mirrors.txt" \
    "$IMAGE_SOURCES_DIR/sources.list" \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.list \
    "$IMAGE_SOURCES_DIR"/sources.list.d/*.sources; do
    if [ ! -f "$saved_file" ]; then
      continue
    fi
    format=list
    case "$saved_file" in
      *.sources) format=deb822 ;;
      "$IMAGE_SOURCES_DIR/apt-mirrors.txt") format=mirror ;;
    esac
    while IFS= read -r uri; do
      if [[ "$uri" =~ ^https?://azure\.archive\.ubuntu\.com/ubuntu/?$ ]] && is_safe_mirror_uri "$uri"; then
        printf '%s\n' "$uri"
        return 0
      fi
    done < <(extract_uris_from_file "$saved_file" "$format")
  done

  return 0
}

fallback_mirror=$(discover_image_mirror)

normalized_sources=$(mktemp)
update_stdout=$(mktemp)
update_stderr=$(mktemp)
trap 'rm -f "$normalized_sources" "$update_stdout" "$update_stderr"' EXIT

rewrite_apt_sources() {
  local mode="$1"
  local fallback_uri="${2:-}"
  local source_file source_format final_newline
  for source_file in \
    "$APT_ETC_DIR/apt-mirrors.txt" \
    "$APT_ETC_DIR/sources.list" \
    "$APT_ETC_DIR"/sources.list.d/*.list \
    "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ ! -f "$source_file" ]; then
      continue
    fi

    source_format=list
    case "$source_file" in
      *.sources) source_format=deb822 ;;
      "$APT_ETC_DIR/apt-mirrors.txt") source_format=mirror ;;
    esac
    final_newline=$(tail -c 1 "$source_file" | wc -l)
    sudo awk -v format="$source_format" -v final_newline="$final_newline" -v mode="$mode" -v fallback_uri="$fallback_uri" '
      function normalize_uri(uri) {
        if (mode == "fallback") {
          if (uri ~ /^https?:\/\/(archive|security)\.ubuntu\.com\/ubuntu\/?$/)
            return fallback_uri
          return uri
        }
        if (uri == "mirror+file:/etc/apt/apt-mirrors.txt")
          return "https://archive.ubuntu.com/ubuntu"
        if (uri ~ /^https?:\/\/azure\.archive\.ubuntu\.com\/ubuntu\/?$/)
          sub(/^https?:\/\/azure\.archive/, "https://archive", uri)
        else if (uri ~ /^http:\/\/(archive|security)\.ubuntu\.com\/ubuntu\/?$/)
          sub(/^http:/, "https:", uri)
        return uri
      }
      function normalize_values(value, all, result, token) {
        result = ""
        while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
          token = substr(value, 1, RLENGTH)
          value = substr(value, RLENGTH + 1)
          match(token, /^[[:space:]]*/)
          result = result substr(token, 1, RLENGTH)
          token = substr(token, RLENGTH + 1)
          if (token ~ /^#/) return result token value
          result = result normalize_uri(token)
          if (!all) return result value
        }
        return result value
      }
      {
        line = $0
        if (format == "deb822") {
          if (line ~ /^[^[:space:]#][^:]*:/) {
            match(line, /^[^:]*:/)
            prefix = substr(line, 1, RLENGTH)
            in_uris = (tolower(prefix) == "uris:")
            if (in_uris)
              line = prefix normalize_values(substr(line, RLENGTH + 1), 1)
          } else if (line ~ /^[[:space:]]*$/) {
            in_uris = 0
          } else if (in_uris && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
            line = normalize_values(line, 1)
          }
        } else if (format == "mirror") {
          line = normalize_values(line, 0)
        } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
          prefix = substr(line, 1, RLENGTH)
          line = prefix normalize_values(substr(line, RLENGTH + 1), 0)
        }
        printf "%s%s", separator, line
        separator = "\n"
      }
      END { if (NR && final_newline) printf "\n" }
    ' "$source_file" >"$normalized_sources"
    if ! cmp -s "$source_file" "$normalized_sources"; then
      sudo tee "$source_file" <"$normalized_sources" >/dev/null
    fi
  done
}

# Use official HTTPS endpoints for existing Ubuntu URI fields. Match complete
# URI tokens so comments, options, signing keys and unrelated repositories stay
# intact. Azure and the preinstalled mirror file resolve to the archive endpoint.
rewrite_apt_sources official

sudo tee "$APT_ETC_DIR/apt.conf.d/99-core-ci-timeouts" >/dev/null <<'EOF'
Acquire::http::Timeout "20";
Acquire::https::Timeout "20";
Acquire::Retries "2";
EOF

sudo tee "$APT_ETC_DIR/apt.conf.d/99-core-ci-error-mode" >/dev/null <<'EOF'
APT::Update::Error-Mode "any";
EOF

current_source_desc="official Ubuntu archive (${OFFICIAL_ARCHIVE_URI})"
printf 'official\t%s\n' "$OFFICIAL_ARCHIVE_URI" | sudo tee "$ACTIVE_SOURCE_FILE" >/dev/null

# Successful canvas installs finish in about one minute. Some GitHub-hosted
# runners hang forever on `apt-get update` (lint/migrate had no job timeout
# and sat on this step for 25+ minutes). Bound the fetch and retry once so a
# bad mirror cannot occupy a runner for the 6-hour default job cap.
APT_GET_TIMEOUT_SECONDS="${APT_GET_TIMEOUT_SECONDS:-180}"
if ! [[ "$APT_GET_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "APT_GET_TIMEOUT_SECONDS must be a positive integer, got: ${APT_GET_TIMEOUT_SECONDS}" >&2
  exit 1
fi

if [ -n "${APT_STEP_DEADLINE_EPOCH:-}" ] && ! [[ "$APT_STEP_DEADLINE_EPOCH" =~ ^[1-9][0-9]*$ ]]; then
  echo "APT_STEP_DEADLINE_EPOCH must be a positive integer, got: ${APT_STEP_DEADLINE_EPOCH}" >&2
  exit 1
fi

resolved_attempt_timeout=""
budget_exhausted=0
last_apt_status=0

resolve_attempt_timeout() {
  local requested="$1"
  if [ -z "${APT_STEP_DEADLINE_EPOCH:-}" ]; then
    resolved_attempt_timeout="$requested"
    return 0
  fi
  local now remaining max_attempt
  now=$(date +%s)
  remaining=$((APT_STEP_DEADLINE_EPOCH - now))
  max_attempt=$((remaining - 10))
  if [ "$max_attempt" -lt 1 ]; then
    echo "apt-get update (index refresh) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS:-unknown}s) exhausted against ${current_source_desc}" >&2
    budget_exhausted=1
    return 124
  fi
  if [ "$requested" -lt "$max_attempt" ]; then
    resolved_attempt_timeout="$requested"
  else
    resolved_attempt_timeout="$max_attempt"
  fi
}

bounded_apt_get() {
  local status=0
  if ! resolve_attempt_timeout "$APT_GET_TIMEOUT_SECONDS"; then
    last_apt_status=124
    return 124
  fi
  if [ "${1:-}" = "update" ]; then
    if sudo timeout --kill-after=10s "${resolved_attempt_timeout}s" apt-get "$@" >"$update_stdout" 2>"$update_stderr"; then
      status=0
    else
      status=$?
    fi
    cat "$update_stdout"
    cat "$update_stderr" >&2
    if [ "$status" -eq 0 ] && grep -Eq '(^(W|E): (Some index files failed to download|Failed to fetch)|^E: |^Err:[0-9]+ )' "$update_stdout" "$update_stderr"; then
      status=100
    fi
    last_apt_status=$status
    return "$status"
  fi
  if sudo timeout --kill-after=10s "${resolved_attempt_timeout}s" apt-get "$@"; then
    last_apt_status=0
    return 0
  else
    last_apt_status=$?
    return "$last_apt_status"
  fi
}

if ! bounded_apt_get update; then
  first_status=$last_apt_status
  if [ "$budget_exhausted" -eq 1 ]; then
    exit "$first_status"
  fi
  if [ -n "${APT_STEP_DEADLINE_EPOCH:-}" ]; then
    remaining=$((APT_STEP_DEADLINE_EPOCH - $(date +%s)))
    if [ "$remaining" -le 15 ]; then
      echo "apt-get update (index refresh) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS:-unknown}s) exhausted against ${current_source_desc} (exit ${first_status})" >&2
      exit "$first_status"
    fi
  fi
  if [ -n "$fallback_mirror" ]; then
    echo "apt-get update (index refresh) failed or timed out after ${APT_GET_TIMEOUT_SECONDS}s against ${current_source_desc}; falling back to runner image mirror (${fallback_mirror}) and retrying once"
    rewrite_apt_sources fallback "$fallback_mirror"
    current_source_desc="runner image mirror (${fallback_mirror})"
    printf 'fallback\t%s\n' "$fallback_mirror" | sudo tee "$ACTIVE_SOURCE_FILE" >/dev/null
  else
    echo "apt-get update (index refresh) failed or timed out after ${APT_GET_TIMEOUT_SECONDS}s against ${current_source_desc}; no runner image fallback mirror available; retrying once"
  fi
  sleep 5
  if ! bounded_apt_get update; then
    second_status=$last_apt_status
    if [ "$budget_exhausted" -eq 0 ]; then
      if [ -n "$fallback_mirror" ]; then
        echo "apt-get update (index refresh) failed against both official Ubuntu archive (${OFFICIAL_ARCHIVE_URI}) and runner image mirror (${fallback_mirror}) (exit ${second_status})" >&2
      else
        echo "apt-get update (index refresh) failed against official Ubuntu archive (${OFFICIAL_ARCHIVE_URI}) after retry (no runner image fallback mirror available; exit ${second_status})" >&2
      fi
    fi
    exit "$second_status"
  fi
fi
