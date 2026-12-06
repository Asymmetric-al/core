#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/apt-own-processes.sh"

install_browser() {
  apt_run_recorded timeout --kill-after=10s 180s bunx --no-install playwright install --with-deps chromium
}

prepare_apt() {
  APT_STEP_DEADLINE_SECONDS=$(( $(cut -d. -f1 /proc/uptime) + 90 )) apt_run_recorded timeout --kill-after=10s 100s bash scripts/github/prepare-apt.sh
}

repair_packages() {
  local repair=(apt_run_recorded sudo env DEBIAN_FRONTEND=noninteractive timeout --kill-after=10s 90s)
  if "${repair[@]}" dpkg --configure -a; then
    "${repair[@]}" apt-get install -f -y
  else
    "${repair[@]}" apt-get install -f -y && "${repair[@]}" dpkg --configure -a
  fi
}

APT_PRESERVE_ACTIVE_SOURCE=1 prepare_apt
first_status=0
install_browser || first_status=$?
if [ "$first_status" -eq 0 ]; then
  exit 0
fi
echo 'Chromium installation failed. Refreshing the runner image mirror before the final attempt.' >&2
apt_end_own_processes 'Chromium installation' || exit "$first_status"
if ! APT_USE_IMAGE_MIRROR=1 prepare_apt; then
  echo 'The runner image mirror refresh failed. Repairing packages and making the final attempt on the current sources.' >&2
fi
apt_end_own_processes 'Chromium installation' || exit "$first_status"
if ! repair_packages; then
  echo 'Package repair failed. Making the final attempt anyway.' >&2
fi
apt_end_own_processes 'Chromium installation' || exit "$first_status"
install_browser
