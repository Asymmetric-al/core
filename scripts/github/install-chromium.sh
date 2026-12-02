#!/usr/bin/env bash
set -euo pipefail

install_browser() {
  timeout --kill-after=10s 180s bunx --no-install playwright install --with-deps chromium
}

APT_PRESERVE_ACTIVE_SOURCE=1 timeout --kill-after=10s 100s bash scripts/github/prepare-apt.sh
if install_browser; then
  exit 0
fi
echo 'Chromium installation failed. Refreshing the runner image mirror before the final attempt.' >&2
APT_USE_IMAGE_MIRROR=1 timeout --kill-after=10s 100s bash scripts/github/prepare-apt.sh
repair=(sudo env DEBIAN_FRONTEND=noninteractive timeout --kill-after=10s 90s)
if "${repair[@]}" dpkg --configure -a; then
  "${repair[@]}" apt-get install -f -y
else
  "${repair[@]}" apt-get install -f -y
  "${repair[@]}" dpkg --configure -a
fi
install_browser
