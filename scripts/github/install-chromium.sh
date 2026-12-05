#!/usr/bin/env bash
set -euo pipefail

install_browser() {
  timeout --kill-after=10s 180s bunx --no-install playwright install --with-deps chromium
}

prepare_apt() {
  APT_STEP_DEADLINE_SECONDS=$(( $(cut -d. -f1 /proc/uptime) + 90 )) timeout --kill-after=10s 100s bash scripts/github/prepare-apt.sh
}

repair_packages() {
  local repair=(sudo env DEBIAN_FRONTEND=noninteractive timeout --kill-after=10s 90s)
  if "${repair[@]}" dpkg --configure -a; then
    "${repair[@]}" apt-get install -f -y
  else
    "${repair[@]}" apt-get install -f -y && "${repair[@]}" dpkg --configure -a
  fi
}

APT_PRESERVE_ACTIVE_SOURCE=1 prepare_apt
if install_browser; then
  exit 0
fi
echo 'Chromium installation failed. Refreshing the runner image mirror before the final attempt.' >&2
if ! APT_USE_IMAGE_MIRROR=1 prepare_apt; then
  echo 'The runner image mirror refresh failed. Repairing packages and making the final attempt on the current sources.' >&2
fi
if ! repair_packages; then
  echo 'Package repair failed. Making the final attempt anyway.' >&2
fi
install_browser
