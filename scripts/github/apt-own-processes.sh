#!/usr/bin/env bash

declare -A apt_own_started=()
apt_own_alive_pids=()
apt_own_ended=0
apt_stat_fields=()
apt_pause_fd=""

apt_pause() {
  if [ -z "$apt_pause_fd" ]; then
    exec {apt_pause_fd}<> <(:)
  fi
  read -r -t 0.5 -u "$apt_pause_fd" _ || true
}

apt_process_stat() {
  local line
  IFS= read -r line 2>/dev/null <"/proc/$1/stat" || return 1
  read -r -a apt_stat_fields <<<"${line##*) }"
}

apt_record_descendants() {
  local root="$1" stat_file pid current
  local -A children=() started=()
  for stat_file in /proc/[0-9]*/stat; do
    pid=${stat_file#/proc/}
    pid=${pid%/stat}
    apt_process_stat "$pid" || continue
    children[${apt_stat_fields[1]}]+=" $pid"
    started[$pid]=${apt_stat_fields[19]}
  done
  local -a queue=("$root")
  while [ "${#queue[@]}" -gt 0 ]; do
    current=${queue[0]}
    queue=("${queue[@]:1}")
    if [ -n "${started[$current]:-}" ]; then
      apt_own_started[$current]=${started[$current]}
    fi
    for pid in ${children[$current]:-}; do
      queue+=("$pid")
    done
  done
}

apt_run_recorded() {
  local pid status=0
  "$@" &
  pid=$!
  while apt_process_stat "$pid" && [ "${apt_stat_fields[0]}" != Z ]; do
    apt_record_descendants "$pid"
    apt_pause
  done
  wait "$pid" || status=$?
  return "$status"
}

apt_find_own_alive() {
  local pid
  apt_own_alive_pids=()
  for pid in "${!apt_own_started[@]}"; do
    if apt_process_stat "$pid" && [ "${apt_stat_fields[0]}" != Z ] && [ "${apt_stat_fields[19]}" = "${apt_own_started[$pid]}" ]; then
      apt_own_alive_pids+=("$pid")
    fi
  done
}

apt_end_own_processes() {
  local label="$1" signal waited
  apt_find_own_alive
  if [ "${#apt_own_alive_pids[@]}" -eq 0 ]; then
    return 0
  fi
  echo "${label}: ending package processes this step started that are still running (${apt_own_alive_pids[*]}) before the next try" >&2
  for signal in TERM KILL; do
    sudo kill "-$signal" "${apt_own_alive_pids[@]}" 2>/dev/null || true
    for ((waited = 0; waited < 20; waited++)); do
      apt_find_own_alive
      if [ "${#apt_own_alive_pids[@]}" -eq 0 ]; then
        apt_own_ended=1
        return 0
      fi
      apt_pause
    done
  done
  echo "${label}: package processes this step started are still running (${apt_own_alive_pids[*]}); not trying again while they may hold the package lock" >&2
  return 1
}
