#!/usr/bin/env bash
set -euo pipefail

APT_ETC_DIR="${APT_ETC_DIR:-/etc/apt}"
APT_MONOTONIC_CLOCK_FILE="${APT_MONOTONIC_CLOCK_FILE:-/proc/uptime}"
OFFICIAL_ARCHIVE_URI="https://archive.ubuntu.com/ubuntu"
IMAGE_SOURCES_DIR="$APT_ETC_DIR/.core-ci-image-sources"
ACTIVE_SOURCE_FILE="$APT_ETC_DIR/.core-ci-apt-source"
FALLBACK_FILES_FILE="$APT_ETC_DIR/.core-ci-fallback-files"
FALLBACK_JOURNAL_FILE="$APT_ETC_DIR/.core-ci-fallback-substitutions"
APT_PRESERVE_ACTIVE_SOURCE="${APT_PRESERVE_ACTIVE_SOURCE:-0}"

# Successful canvas installs finish in about one minute. Some GitHub-hosted
# runners hang forever on `apt-get update` (lint/migrate had no job timeout
# and sat on this step for 25+ minutes). Bound the fetch and retry once so a
# bad mirror cannot occupy a runner for the 6-hour default job cap.
APT_GET_TIMEOUT_SECONDS="${APT_GET_TIMEOUT_SECONDS:-180}"
if ! [[ "$APT_GET_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] || [ "${#APT_GET_TIMEOUT_SECONDS}" -gt 4 ] || [ "$APT_GET_TIMEOUT_SECONDS" -gt 3600 ]; then
  echo "APT_GET_TIMEOUT_SECONDS must be a positive integer <= 3600, got: ${APT_GET_TIMEOUT_SECONDS}" >&2
  exit 1
fi

if [ -n "${APT_STEP_DEADLINE_SECONDS:-}" ]; then
  if ! [[ "$APT_STEP_DEADLINE_SECONDS" =~ ^[0-9]+$ ]] || [ "${#APT_STEP_DEADLINE_SECONDS}" -gt 10 ]; then
    echo "APT_STEP_DEADLINE_SECONDS must be a non-negative integer, got: ${APT_STEP_DEADLINE_SECONDS}" >&2
    exit 1
  fi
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

format_source_origin() {
  local uri="$1"
  printf '%s' "$uri" | sed -E 's|^(https?://)([^/@]+@)?([^/:?#]+).*|\1\3|'
}

extract_uri_host() {
  local uri="$1"
  printf '%s' "$uri" | sed -E 's|^https?://([^/@]+@)?([^/:?#]+).*|\2|' | tr '[:upper:]' '[:lower:]'
}

is_safe_mirror_uri() {
  local uri="$1"
  local uri_re='^https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/%+-]*)?$'
  local official_re='^https?://(archive|security)\.ubuntu\.com(:[0-9]+)?(/|$)'
  [[ "$uri" =~ $uri_re ]] || return 1
  if [[ "$uri" =~ $official_re ]]; then
    return 1
  fi
  return 0
}

normalized_sources=""
update_stdout=""
update_stderr=""
apt_update_config=""
planned_journal=""
snapshot_stage=""
journal_stage=""

cleanup() {
  rm -f "$normalized_sources" "$update_stdout" "$update_stderr" "$apt_update_config" "$planned_journal"
  if [ -n "$snapshot_stage" ] && [ -d "$snapshot_stage" ]; then
    sudo rm -rf "$snapshot_stage"
  fi
  if [ -n "$journal_stage" ] && [ -f "$journal_stage" ]; then
    sudo rm -f "$journal_stage"
  fi
}
trap cleanup EXIT

normalized_sources=$(mktemp)
update_stdout=$(mktemp)
update_stderr=$(mktemp)
apt_update_config=$(mktemp)
planned_journal=$(mktemp)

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

# Capture a complete, atomic snapshot of the runner image's untouched
# (Microsoft-disabled) apt files for read-only fallback discovery. Never copy
# this snapshot back over /etc/apt.
if [ ! -f "$IMAGE_SOURCES_DIR/.complete" ]; then
  if [ -e "$IMAGE_SOURCES_DIR" ]; then
    sudo rm -rf "$IMAGE_SOURCES_DIR"
  fi
  snapshot_stage="$APT_ETC_DIR/.core-ci-image-sources.tmp.$$"
  sudo rm -rf "$snapshot_stage"
  sudo mkdir -p "$snapshot_stage/sources.list.d"
  for source_file in "$APT_ETC_DIR/apt-mirrors.txt" "$APT_ETC_DIR/sources.list"; do
    if [ -f "$source_file" ]; then
      sudo cp "$source_file" "$snapshot_stage/$(basename "$source_file")"
    fi
  done
  for source_file in \
    "$APT_ETC_DIR"/sources.list.d/*.list \
    "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ -f "$source_file" ]; then
      sudo cp "$source_file" "$snapshot_stage/sources.list.d/$(basename "$source_file")"
    fi
  done
  printf 'complete\n' | sudo tee "$snapshot_stage/.complete" >/dev/null
  sudo mv "$snapshot_stage" "$IMAGE_SOURCES_DIR"
  snapshot_stage=""
fi

extract_active_uris_from_file() {
  local file="$1"
  local format="$2"
  awk -v format="$format" '
    function flush_stanza(i) {
      if (stanza_enabled && stanza_has_deb && stanza_uri_count > 0) {
        for (i = 1; i <= stanza_uri_count; i++) print stanza_uris[i]
      }
      stanza_enabled = 1
      stanza_has_deb = 0
      stanza_uri_count = 0
      in_uris = 0
      in_types = 0
    }
    function record_uri(tok) {
      if (tok ~ /^https?:\/\// || tok ~ /^mirror\+file:/) {
        if (format == "deb822") {
          stanza_uri_count++
          stanza_uris[stanza_uri_count] = tok
        } else {
          print tok
        }
      }
    }
    function scan_values(value, all, token) {
      while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
        token = substr(value, 1, RLENGTH)
        value = substr(value, RLENGTH + 1)
        sub(/^[[:space:]]*/, "", token)
        if (token ~ /^#/) return
        record_uri(token)
        if (!all) return
      }
    }
    function scan_types(value, n, parts, i) {
      n = split(value, parts, /[[:space:]]+/)
      for (i = 1; i <= n; i++) {
        if (parts[i] == "") continue
        if (parts[i] ~ /^#/) break
        if (parts[i] == "deb") stanza_has_deb = 1
      }
    }
    BEGIN {
      stanza_enabled = 1
      stanza_has_deb = 0
      stanza_uri_count = 0
      in_uris = 0
      in_types = 0
    }
    {
      line = $0
      if (format == "deb822") {
        if (line ~ /^[[:space:]]*$/) {
          flush_stanza()
        } else if (line ~ /^[^[:space:]#][^:]*:/) {
          match(line, /^[^:]*:/)
          prefix = substr(line, 1, RLENGTH)
          key = tolower(prefix)
          rest = substr(line, RLENGTH + 1)
          in_uris = (key == "uris:")
          in_types = (key == "types:")
          if (in_uris) {
            scan_values(rest, 1)
          } else if (key == "enabled:") {
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
            if (tolower(rest) !~ /^(yes|true|1|on)$/) stanza_enabled = 0
          } else if (in_types) {
            scan_types(rest)
          }
        } else if (in_uris && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_values(line, 1)
        } else if (in_types && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_types(line)
        }
      } else if (match(line, /^[[:space:]]*deb[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
        scan_values(substr(line, RLENGTH + 1), 0)
      }
    }
    END { if (format == "deb822") flush_stanza() }
  ' "$file"
}

extract_ubuntu_uris_from_file() {
  local file="$1"
  local format="$2"
  local base_name
  base_name=$(basename "$file")
  awk -v format="$format" -v base_name="$base_name" '
    function is_ubuntu_file_name(name) {
      return (name == "sources.list" || name == "ubuntu.sources" || name == "ubuntu.list")
    }
    function is_ubuntu_uri(uri) {
      return (uri ~ /^https?:\/\/([^\/@]+@)?([A-Za-z0-9-]+\.)*ubuntu\.com(:[0-9]+)?(\/|$)/ || uri ~ /^https?:\/\/[^\/]+\/ubuntu-ports(\/|$)/)
    }
    function is_ubuntu_keyring(text) {
      return (tolower(text) ~ /(^|[[:space:]\/=,])ubuntu-(archive-)?keyring/)
    }
    function flush_stanza(i) {
      if (stanza_enabled && stanza_has_deb && stanza_uri_count > 0) {
        for (i = 1; i <= stanza_uri_count; i++) {
          if (stanza_ubuntu_keyring || is_ubuntu_file_name(base_name) || is_ubuntu_uri(stanza_uris[i])) {
            print stanza_uris[i]
          }
        }
      }
      stanza_enabled = 1
      stanza_has_deb = 0
      stanza_ubuntu_keyring = 0
      stanza_uri_count = 0
      in_uris = 0
      in_types = 0
      in_signed_by = 0
    }
    function scan_values(value, all, token) {
      while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
        token = substr(value, 1, RLENGTH)
        value = substr(value, RLENGTH + 1)
        sub(/^[[:space:]]*/, "", token)
        if (token ~ /^#/) return
        if (token ~ /^https?:\/\//) {
          if (format == "deb822") {
            stanza_uri_count++
            stanza_uris[stanza_uri_count] = token
          } else {
            return token
          }
        }
        if (!all) return ""
      }
      return ""
    }
    function scan_types(value, n, parts, i) {
      n = split(value, parts, /[[:space:]]+/)
      for (i = 1; i <= n; i++) {
        if (parts[i] == "") continue
        if (parts[i] ~ /^#/) break
        if (parts[i] == "deb") stanza_has_deb = 1
      }
    }
    BEGIN {
      stanza_enabled = 1
      stanza_has_deb = 0
      stanza_ubuntu_keyring = 0
      stanza_uri_count = 0
      in_uris = 0
      in_types = 0
      in_signed_by = 0
    }
    {
      line = $0
      if (format == "deb822") {
        if (line ~ /^[[:space:]]*$/) {
          flush_stanza()
        } else if (line ~ /^[^[:space:]#][^:]*:/) {
          match(line, /^[^:]*:/)
          prefix = substr(line, 1, RLENGTH)
          key = tolower(prefix)
          rest = substr(line, RLENGTH + 1)
          in_uris = (key == "uris:")
          in_types = (key == "types:")
          in_signed_by = (key == "signed-by:")
          if (in_uris) {
            scan_values(rest, 1)
          } else if (key == "enabled:") {
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
            if (tolower(rest) !~ /^(yes|true|1|on)$/) stanza_enabled = 0
          } else if (in_types) {
            scan_types(rest)
          } else if (in_signed_by && is_ubuntu_keyring(rest)) {
            stanza_ubuntu_keyring = 1
          }
        } else if (in_uris && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_values(line, 1)
        } else if (in_types && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_types(line)
        } else if (in_signed_by && line ~ /^[[:space:]]/ && is_ubuntu_keyring(line)) {
          stanza_ubuntu_keyring = 1
        }
      } else if (match(line, /^[[:space:]]*deb[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
        prefix = substr(line, 1, RLENGTH)
        uri = scan_values(substr(line, RLENGTH + 1), 0)
        if (uri != "") {
          if (is_ubuntu_keyring(prefix) || is_ubuntu_file_name(base_name) || is_ubuntu_uri(uri)) {
            print uri
          }
        }
      }
    }
    END { if (format == "deb822") flush_stanza() }
  ' "$file"
}

extract_qualified_mirrors_from_list() {
  local file="$1"
  awk '
    {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      sub(/[[:space:]]+$/, "", line)
      if (line == "" || line ~ /^#/) next
      n = split(line, tok, /[[:space:]]+/)
      uri = tok[1]
      if (uri !~ /^https?:\/\//) next
      prio = 2147483647
      valid = 1
      for (i = 2; i <= n; i++) {
        if (tok[i] ~ /^priority:[0-9]+$/) {
          pstr = substr(tok[i], 10)
          if (length(pstr) <= 9) {
            prio = pstr + 0
          } else {
            valid = 0
            break
          }
        } else {
          valid = 0
          break
        }
      }
      if (valid) printf "%d\t%d\t%s\n", prio, NR, uri
    }
  ' "$file" | sort -t $'\t' -k1,1n -k2,2n | cut -f3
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
    done < <(extract_active_uris_from_file "$saved_file" "$format")
  done

  if [ "$uses_mirror_file" -eq 1 ] && [ -f "$IMAGE_SOURCES_DIR/apt-mirrors.txt" ]; then
    while IFS= read -r uri; do
      if is_safe_mirror_uri "$uri"; then
        printf '%s\n' "$uri"
        return 0
      fi
    done < <(extract_qualified_mirrors_from_list "$IMAGE_SOURCES_DIR/apt-mirrors.txt")
  fi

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
      if [[ "$uri" =~ ^https?://azure\.archive\.ubuntu\.com/ubuntu/?$ ]] && is_safe_mirror_uri "$uri"; then
        printf '%s\n' "$uri"
        return 0
      fi
    done < <(extract_active_uris_from_file "$saved_file" "$format")
  done

  return 0
}

fallback_mirror=$(discover_image_mirror)

reverse_journaled_substitutions() {
  if [ ! -f "$FALLBACK_JOURNAL_FILE" ]; then
    return 0
  fi
  local source_file rel_path source_format final_newline
  for source_file in \
    "$APT_ETC_DIR/sources.list" \
    "$APT_ETC_DIR"/sources.list.d/*.list \
    "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ ! -f "$source_file" ]; then
      continue
    fi
    rel_path="${source_file#"$APT_ETC_DIR"/}"
    if ! awk -F '\t' -v rel="$rel_path" '$1 == rel { found = 1; exit } END { exit !found }' "$FALLBACK_JOURNAL_FILE"; then
      continue
    fi
    source_format=list
    if [[ "$source_file" == *.sources ]]; then
      source_format=deb822
    fi
    final_newline=$(tail -c 1 "$source_file" | wc -l)
    awk \
      -v format="$source_format" \
      -v final_newline="$final_newline" \
      -v rel_path="$rel_path" \
      -v journal_file="$FALLBACK_JOURNAL_FILE" '
      BEGIN {
        while ((getline jline < journal_file) > 0) {
          jn = split(jline, jf, "\t")
          if (jn >= 4 && jf[1] == rel_path) {
            orig_by_key[jf[4] SUBSEP jf[2]] = jf[3]
            tracked_repl[jf[4]] = 1
          }
        }
        close(journal_file)
      }
      function reverse_uri(uri, key) {
        if (uri in tracked_repl) {
          repl_occ[uri]++
          key = uri SUBSEP repl_occ[uri]
          if (key in orig_by_key) {
            return orig_by_key[key]
          }
        }
        return uri
      }
      function reverse_values(value, all, result, token) {
        result = ""
        while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
          token = substr(value, 1, RLENGTH)
          value = substr(value, RLENGTH + 1)
          match(token, /^[[:space:]]*/)
          result = result substr(token, 1, RLENGTH)
          token = substr(token, RLENGTH + 1)
          if (token ~ /^#/) return result token value
          result = result reverse_uri(token)
          if (!all) return result value
        }
        return result value
      }
      function emit_line(out_line) {
        printf "%s%s", separator, out_line
        separator = "\n"
      }
      function flush_stanza(i, enabled, in_uris, sline, prefix, key, rest) {
        if (stanza_n == 0) return
        enabled = 1
        for (i = 1; i <= stanza_n; i++) {
          sline = stanza_lines[i]
          if (sline ~ /^[^[:space:]#][^:]*:/) {
            match(sline, /^[^:]*:/)
            key = tolower(substr(sline, 1, RLENGTH))
            rest = substr(sline, RLENGTH + 1)
            if (key == "enabled:") {
              gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
              if (tolower(rest) !~ /^(yes|true|1|on)$/) enabled = 0
            }
          }
        }
        in_uris = 0
        for (i = 1; i <= stanza_n; i++) {
          sline = stanza_lines[i]
          if (enabled) {
            if (sline ~ /^[^[:space:]#][^:]*:/) {
              match(sline, /^[^:]*:/)
              prefix = substr(sline, 1, RLENGTH)
              in_uris = (tolower(prefix) == "uris:")
              if (in_uris)
                sline = prefix reverse_values(substr(sline, RLENGTH + 1), 1)
            } else if (in_uris && sline ~ /^[[:space:]]/ && sline !~ /^[[:space:]]*#/) {
              sline = reverse_values(sline, 1)
            }
          }
          emit_line(sline)
        }
        stanza_n = 0
      }
      {
        line = $0
        if (format == "deb822") {
          if (line ~ /^[[:space:]]*$/) {
            flush_stanza()
            emit_line(line)
          } else {
            stanza_n++
            stanza_lines[stanza_n] = line
          }
        } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
          prefix = substr(line, 1, RLENGTH)
          rest = substr(line, RLENGTH + 1)
          line = prefix reverse_values(rest, 0)
          emit_line(line)
        } else {
          emit_line(line)
        }
      }
      END {
        if (format == "deb822") flush_stanza()
        if (NR && final_newline) printf "\n"
      }
    ' "$source_file" >"$normalized_sources"
    if ! cmp -s "$source_file" "$normalized_sources"; then
      sudo tee "$source_file" <"$normalized_sources" >/dev/null
    fi
  done
  sudo rm -f "$FALLBACK_JOURNAL_FILE" "$FALLBACK_FILES_FILE"
}

rewrite_apt_sources() {
  local mode="$1"
  local target_uri="${2:-}"
  local source_file rel_path source_format final_newline
  if [ "$mode" = "official" ]; then
    reverse_journaled_substitutions
    if [ -f "$FALLBACK_FILES_FILE" ]; then
      sudo rm -f "$FALLBACK_FILES_FILE"
    fi
  fi

  if [ "$mode" = "fallback" ]; then
    : >"$planned_journal"
    for source_file in \
      "$APT_ETC_DIR/sources.list" \
      "$APT_ETC_DIR"/sources.list.d/*.list \
      "$APT_ETC_DIR"/sources.list.d/*.sources; do
      if [ ! -f "$source_file" ]; then
        continue
      fi
      rel_path="${source_file#"$APT_ETC_DIR"/}"
      source_format=list
      if [[ "$source_file" == *.sources ]]; then
        source_format=deb822
      fi
      awk \
        -v format="$source_format" \
        -v rel_path="$rel_path" \
        -v target_uri="$target_uri" '
        function plan_uri(uri) {
          if (uri ~ /^https?:\/\/(archive|security)\.ubuntu\.com\/ubuntu\/?$/) {
            target_occ++
            printf "%s\t%d\t%s\t%s\n", rel_path, target_occ, uri, target_uri
          } else if (uri == target_uri) {
            target_occ++
          }
        }
        function plan_values(value, all, token) {
          while (match(value, /^[[:space:]]*[^[:space:]]+/)) {
            token = substr(value, 1, RLENGTH)
            value = substr(value, RLENGTH + 1)
            sub(/^[[:space:]]*/, "", token)
            if (token ~ /^#/) return
            plan_uri(token)
            if (!all) return
          }
        }
        function flush_stanza(i, enabled, in_uris, sline, prefix, key, rest) {
          if (stanza_n == 0) return
          enabled = 1
          for (i = 1; i <= stanza_n; i++) {
            sline = stanza_lines[i]
            if (sline ~ /^[^[:space:]#][^:]*:/) {
              match(sline, /^[^:]*:/)
              key = tolower(substr(sline, 1, RLENGTH))
              rest = substr(sline, RLENGTH + 1)
              if (key == "enabled:") {
                gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
                if (tolower(rest) !~ /^(yes|true|1|on)$/) enabled = 0
              }
            }
          }
          in_uris = 0
          for (i = 1; i <= stanza_n; i++) {
            sline = stanza_lines[i]
            if (enabled) {
              if (sline ~ /^[^[:space:]#][^:]*:/) {
                match(sline, /^[^:]*:/)
                prefix = substr(sline, 1, RLENGTH)
                in_uris = (tolower(prefix) == "uris:")
                if (in_uris) plan_values(substr(sline, RLENGTH + 1), 1)
              } else if (in_uris && sline ~ /^[[:space:]]/ && sline !~ /^[[:space:]]*#/) {
                plan_values(sline, 1)
              }
            }
          }
          stanza_n = 0
        }
        {
          line = $0
          if (format == "deb822") {
            if (line ~ /^[[:space:]]*$/) {
              flush_stanza()
            } else {
              stanza_n++
              stanza_lines[stanza_n] = line
            }
          } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
            plan_values(substr(line, RLENGTH + 1), 0)
          }
        }
        END { if (format == "deb822") flush_stanza() }
      ' "$source_file" >>"$planned_journal"
    done
    journal_stage="$APT_ETC_DIR/.core-ci-fallback-substitutions.tmp.$$"
    sudo tee "$journal_stage" <"$planned_journal" >/dev/null
    sudo mv "$journal_stage" "$FALLBACK_JOURNAL_FILE"
    journal_stage=""
  fi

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
    sudo awk \
      -v format="$source_format" \
      -v final_newline="$final_newline" \
      -v mode="$mode" \
      -v target_uri="$target_uri" '
      function normalize_uri(uri) {
        if (mode == "fallback") {
          if (uri ~ /^https?:\/\/(archive|security)\.ubuntu\.com\/ubuntu\/?$/)
            return target_uri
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
      function emit_line(out_line) {
        printf "%s%s", separator, out_line
        separator = "\n"
      }
      function flush_stanza(i, enabled, in_uris, sline, prefix, key, rest) {
        if (stanza_n == 0) return
        enabled = 1
        for (i = 1; i <= stanza_n; i++) {
          sline = stanza_lines[i]
          if (sline ~ /^[^[:space:]#][^:]*:/) {
            match(sline, /^[^:]*:/)
            key = tolower(substr(sline, 1, RLENGTH))
            rest = substr(sline, RLENGTH + 1)
            if (key == "enabled:") {
              gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
              if (tolower(rest) !~ /^(yes|true|1|on)$/) enabled = 0
            }
          }
        }
        in_uris = 0
        for (i = 1; i <= stanza_n; i++) {
          sline = stanza_lines[i]
          if (mode == "official" || enabled) {
            if (sline ~ /^[^[:space:]#][^:]*:/) {
              match(sline, /^[^:]*:/)
              prefix = substr(sline, 1, RLENGTH)
              in_uris = (tolower(prefix) == "uris:")
              if (in_uris)
                sline = prefix normalize_values(substr(sline, RLENGTH + 1), 1)
            } else if (in_uris && sline ~ /^[[:space:]]/ && sline !~ /^[[:space:]]*#/) {
              sline = normalize_values(sline, 1)
            }
          }
          emit_line(sline)
        }
        stanza_n = 0
      }
      {
        line = $0
        if (format == "deb822") {
          if (line ~ /^[[:space:]]*$/) {
            flush_stanza()
            emit_line(line)
          } else {
            stanza_n++
            stanza_lines[stanza_n] = line
          }
        } else if (format == "mirror") {
          if (mode == "official") {
            line = normalize_values(line, 0)
          }
          emit_line(line)
        } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?/)) {
          prefix = substr(line, 1, RLENGTH)
          rest = substr(line, RLENGTH + 1)
          line = prefix normalize_values(rest, 0)
          emit_line(line)
        } else {
          emit_line(line)
        }
      }
      END {
        if (format == "deb822") flush_stanza()
        if (NR && final_newline) printf "\n"
      }
    ' "$source_file" >"$normalized_sources"
    if ! cmp -s "$source_file" "$normalized_sources"; then
      sudo tee "$source_file" <"$normalized_sources" >/dev/null
    fi
  done
}

prev_source_kind=""
prev_source_uri=""
if [ -f "$ACTIVE_SOURCE_FILE" ]; then
  IFS=$'\t' read -r prev_source_kind prev_source_uri <"$ACTIVE_SOURCE_FILE" || true
fi

active_mode="official"
active_uri="$OFFICIAL_ARCHIVE_URI"
active_fallback_host=""
can_fallback=0
official_origin=$(format_source_origin "$OFFICIAL_ARCHIVE_URI")

if [ "${APT_USE_IMAGE_MIRROR:-0}" = "1" ] || { [ "${APT_PREFER_IMAGE_MIRROR:-0}" = "1" ] && [ -n "$fallback_mirror" ]; }; then
  if [ -z "$fallback_mirror" ]; then
    echo "No qualified runner image mirror is available" >&2
    exit 1
  fi
  rewrite_apt_sources official
  rewrite_apt_sources fallback "$fallback_mirror"
  active_mode="fallback"
  active_uri="$fallback_mirror"
  active_fallback_host=$(extract_uri_host "$active_uri")
  current_source_desc="runner image mirror ($(format_source_origin "$active_uri"))"
  printf 'fallback\t%s\n' "$active_uri" | sudo tee "$ACTIVE_SOURCE_FILE" >/dev/null
elif [ "$APT_PRESERVE_ACTIVE_SOURCE" = "1" ] && [ "$prev_source_kind" = "fallback" ] && [ -n "$prev_source_uri" ] && is_safe_mirror_uri "$prev_source_uri"; then
  # Same-run retry refresh stays on the fallback mirror that answered earlier
  # rather than going back to a hung official archive.
  active_mode="fallback"
  active_uri="$prev_source_uri"
  active_fallback_host=$(extract_uri_host "$active_uri")
  can_fallback=0
  current_source_desc="runner image mirror ($(format_source_origin "$active_uri"))"
else
  # Use official HTTPS endpoints for existing Ubuntu URI fields, reversing only
  # our own journaled fallback substitutions when returning from fallback or a
  # previous interrupted rewrite.
  rewrite_apt_sources official
  active_mode="official"
  active_uri="$OFFICIAL_ARCHIVE_URI"
  if [ -n "$fallback_mirror" ]; then
    can_fallback=1
  fi
  current_source_desc="official Ubuntu archive (${official_origin})"
  printf 'official\t%s\n' "$OFFICIAL_ARCHIVE_URI" | sudo tee "$ACTIVE_SOURCE_FILE" >/dev/null
fi

sudo tee "$APT_ETC_DIR/apt.conf.d/99-core-ci-timeouts" >/dev/null <<'EOF'
Acquire::http::Timeout "20";
Acquire::https::Timeout "20";
Acquire::Retries "2";
EOF

# Scope strict update completeness strictly to this invocation via APT_CONFIG
# so later steps keep their own apt policy unchanged.
cat >"$apt_update_config" <<'EOF'
APT::Update::Error-Mode "any";
EOF

resolved_attempt_timeout=""
budget_exhausted=0
clock_error=0
last_apt_status=0
ubuntu_target_hosts=""

refresh_ubuntu_target_hosts() {
  local hosts=",archive.ubuntu.com,security.ubuntu.com,"
  local source_file format uri host
  if [ -n "$active_fallback_host" ]; then
    hosts="${hosts}${active_fallback_host},"
  fi
  for source_file in \
    "$APT_ETC_DIR/sources.list" \
    "$APT_ETC_DIR"/sources.list.d/*.list \
    "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ ! -f "$source_file" ]; then
      continue
    fi
    format=list
    if [[ "$source_file" == *.sources ]]; then
      format=deb822
    fi
    while IFS= read -r uri; do
      host=$(extract_uri_host "$uri")
      if [ -n "$host" ]; then
        case "$hosts" in
          *",${host},"*) ;;
          *) hosts="${hosts}${host}," ;;
        esac
      fi
    done < <(extract_ubuntu_uris_from_file "$source_file" "$format")
  done
  ubuntu_target_hosts="$hosts"
}

resolve_attempt_timeout() {
  local requested="$1"
  local reserve_for_second="${2:-0}"
  if [ -z "${APT_STEP_DEADLINE_SECONDS:-}" ]; then
    resolved_attempt_timeout="$requested"
    return 0
  fi
  local now remaining max_attempt reserved_max
  if ! now=$(monotonic_seconds); then
    clock_error=1
    return 1
  fi
  remaining=$((APT_STEP_DEADLINE_SECONDS - now))
  max_attempt=$((remaining - 10))
  if [ "$max_attempt" -lt 1 ]; then
    echo "apt-get update (index refresh) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS:-unknown}s) exhausted against ${current_source_desc}" >&2
    budget_exhausted=1
    return 124
  fi
  if [ "$reserve_for_second" -eq 1 ]; then
    if [ "$remaining" -lt 28 ]; then
      echo "apt-get update (index refresh) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS:-unknown}s) leaves too little time (${remaining}s remaining, need at least 28s) to reserve a share for the fallback source against ${current_source_desc}" >&2
      budget_exhausted=1
      return 124
    fi
    reserved_max=$(((remaining - 26) / 2))
    if [ "$reserved_max" -lt "$max_attempt" ]; then
      max_attempt="$reserved_max"
    fi
  fi
  if [ "$requested" -lt "$max_attempt" ]; then
    resolved_attempt_timeout="$requested"
  else
    resolved_attempt_timeout="$max_attempt"
  fi
}

is_ubuntu_target_host() {
  local host="$1"
  case "$ubuntu_target_hosts" in
    *",${host},"*) return 0 ;;
  esac
  if [[ "$host" == "ubuntu.com" || "$host" == *.ubuntu.com ]]; then
    return 0
  fi
  return 1
}

classify_update_output() {
  local raw_status="$1"
  local unknown_error=0
  local ubuntu_failed=0
  local unrelated_origins=""
  local line uri host origin

  if [ "$raw_status" -eq 0 ]; then
    if ! grep -Eq '^(E: |W: (Failed to fetch |Some index files failed to download))' "$update_stderr"; then
      return 0
    fi
  elif [ "$raw_status" -eq 124 ] || [ "$raw_status" -eq 137 ] || [ "$raw_status" -ge 128 ]; then
    return "$raw_status"
  fi

  local fetch_re='^(E|W): Failed to fetch (https?://[^[:space:]]+)'
  local repo_re="^E: The repository '(https?://[^[:space:]']+)"
  local summary_re='^(E|W): Some index files failed to download\.'
  local err_http_re='^Err:[0-9]+ (https?://[^[:space:]]+)'

  while IFS= read -r line; do
    uri=""
    if [[ "$line" =~ $fetch_re ]]; then
      uri="${BASH_REMATCH[2]}"
    elif [[ "$line" =~ $repo_re ]]; then
      uri="${BASH_REMATCH[1]}"
    elif [[ "$line" =~ $summary_re ]]; then
      continue
    elif [[ "$line" =~ ^(E|W):[[:space:]]+Failed[[:space:]]+to[[:space:]]+fetch[[:space:]] ]]; then
      unknown_error=1
      continue
    elif [[ "$line" == E:* ]]; then
      unknown_error=1
      continue
    else
      continue
    fi

    host=$(extract_uri_host "$uri")
    if [ -z "$host" ]; then
      unknown_error=1
    elif is_ubuntu_target_host "$host"; then
      ubuntu_failed=1
    else
      origin=$(format_source_origin "$uri")
      case ",${unrelated_origins}," in
        *",${origin},"*) ;;
        *)
          if [ -n "$unrelated_origins" ]; then
            unrelated_origins="${unrelated_origins}, ${origin}"
          else
            unrelated_origins="$origin"
          fi
          ;;
      esac
    fi
  done <"$update_stderr"

  while IFS= read -r line; do
    if [[ "$line" =~ $err_http_re ]]; then
      uri="${BASH_REMATCH[1]}"
      host=$(extract_uri_host "$uri")
      if [ -z "$host" ]; then
        unknown_error=1
      elif is_ubuntu_target_host "$host"; then
        ubuntu_failed=1
      else
        origin=$(format_source_origin "$uri")
        case ",${unrelated_origins}," in
          *",${origin},"*) ;;
          *)
            if [ -n "$unrelated_origins" ]; then
              unrelated_origins="${unrelated_origins}, ${origin}"
            else
              unrelated_origins="$origin"
            fi
            ;;
        esac
      fi
    elif [[ "$line" =~ ^Err:[0-9]+\  ]]; then
      unknown_error=1
    fi
  done <"$update_stdout"

  if [ "$unknown_error" -eq 0 ] && [ "$ubuntu_failed" -eq 0 ] && [ -n "$unrelated_origins" ]; then
    echo "Warning: apt-get update reported failure(s) only for unrelated source(s) (${unrelated_origins}); Ubuntu indexes refreshed" >&2
    return 0
  fi

  if [ "$raw_status" -ne 0 ]; then
    return "$raw_status"
  fi
  return 100
}

reserve_second_source=0

bounded_apt_get() {
  local status=0
  if ! resolve_attempt_timeout "$APT_GET_TIMEOUT_SECONDS" "$reserve_second_source"; then
    if [ "$clock_error" -eq 1 ]; then
      last_apt_status=1
      return 1
    fi
    last_apt_status=124
    return 124
  fi
  if [ "${1:-}" = "update" ]; then
    refresh_ubuntu_target_hosts
    if sudo env LC_ALL=C APT_CONFIG="$apt_update_config" timeout --kill-after=10s "${resolved_attempt_timeout}s" apt-get "$@" >"$update_stdout" 2>"$update_stderr"; then
      status=0
    else
      status=$?
    fi
    cat "$update_stdout"
    cat "$update_stderr" >&2
    if classify_update_output "$status"; then
      last_apt_status=0
      return 0
    else
      last_apt_status=$?
      return "$last_apt_status"
    fi
  fi
  if sudo env LC_ALL=C timeout --kill-after=10s "${resolved_attempt_timeout}s" apt-get "$@"; then
    last_apt_status=0
    return 0
  else
    last_apt_status=$?
    return "$last_apt_status"
  fi
}

reserve_second_source="$can_fallback"
if ! bounded_apt_get update; then
  first_status=$last_apt_status
  if [ "$clock_error" -eq 1 ]; then
    exit 1
  fi
  if [ "$budget_exhausted" -eq 1 ]; then
    exit "$first_status"
  fi
  if [ -n "${APT_STEP_DEADLINE_SECONDS:-}" ]; then
    if ! now=$(monotonic_seconds); then
      exit 1
    fi
    remaining=$((APT_STEP_DEADLINE_SECONDS - now))
    if [ "$remaining" -le 15 ]; then
      echo "apt-get update (index refresh) stopped: step time budget (${APT_STEP_TIMEOUT_SECONDS:-unknown}s) exhausted against ${current_source_desc} (exit ${first_status})" >&2
      exit "$first_status"
    fi
  fi
  tried_both=0
  if [ "$can_fallback" -eq 1 ] && [ -n "$fallback_mirror" ]; then
    fallback_origin=$(format_source_origin "$fallback_mirror")
    echo "apt-get update (index refresh) failed or timed out after ${APT_GET_TIMEOUT_SECONDS}s against ${current_source_desc}; falling back to runner image mirror (${fallback_origin}) and retrying once"
    rewrite_apt_sources fallback "$fallback_mirror"
    active_mode="fallback"
    active_uri="$fallback_mirror"
    active_fallback_host=$(extract_uri_host "$fallback_mirror")
    current_source_desc="runner image mirror (${fallback_origin})"
    printf 'fallback\t%s\n' "$fallback_mirror" | sudo tee "$ACTIVE_SOURCE_FILE" >/dev/null
    tried_both=1
  elif [ "$active_mode" = "fallback" ]; then
    echo "apt-get update (index refresh) failed or timed out after ${APT_GET_TIMEOUT_SECONDS}s against ${current_source_desc}; retrying once"
  else
    echo "apt-get update (index refresh) failed or timed out after ${APT_GET_TIMEOUT_SECONDS}s against ${current_source_desc}; no runner image fallback mirror available; retrying once"
  fi
  sleep 5
  reserve_second_source=0
  if ! bounded_apt_get update; then
    second_status=$last_apt_status
    if [ "$clock_error" -eq 1 ]; then
      exit 1
    fi
    if [ "$budget_exhausted" -eq 0 ]; then
      if [ "$tried_both" -eq 1 ]; then
        echo "apt-get update (index refresh) failed against both official Ubuntu archive (${official_origin}) and runner image mirror (${fallback_origin}) (exit ${second_status})" >&2
      elif [ "$active_mode" = "fallback" ]; then
        echo "apt-get update (index refresh) failed against ${current_source_desc} after retry (exit ${second_status})" >&2
      else
        echo "apt-get update (index refresh) failed against official Ubuntu archive (${official_origin}) after retry (no runner image fallback mirror available; exit ${second_status})" >&2
      fi
    fi
    exit "$second_status"
  fi
fi
