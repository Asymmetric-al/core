#!/usr/bin/env bash
set -euo pipefail

version=3.2.3
asset="canvas-v${version}-napi-v7-linux-x64.tar.gz"
archive_sha=886d1cc270d4caad1d1698ee97532e79c60e992e16fe5f37f2d3bb058f4292b0
binary_sha=c7c6d947ab98b1e33e9618b1d00951da720bd9d69b981b34b46b9e7ca3c0aa8b

case "${1:-}" in
  stage)
    if [[ "$(uname -sm)" != "Linux x86_64" ]] || ! jq -e --arg pin "$version" '(.dependencies.canvas // .devDependencies.canvas) == $pin' package.json >/dev/null; then
      echo "The canvas prebuild requires the pinned canvas version and Linux x64" >&2
      exit 1
    fi
    url="https://github.com/Automattic/node-canvas/releases/download/v${version}/${asset}"
    digest=$(printf '%s' "$url" | sha512sum)
    cache="${npm_config_cache:-$HOME/.npm}/_prebuilds"
    mkdir -p "$cache"
    target="$cache/${digest:0:6}-$asset"
    if [[ -f "$target" ]] && printf '%s  %s\n' "$archive_sha" "$target" | sha256sum --check --status; then
      exit 0
    fi
    archive=$(mktemp "$cache/.canvas-XXXXXX")
    trap 'rm -f -- "$archive"' EXIT
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 90 "$url" >"$archive"
    printf '%s  %s\n' "$archive_sha" "$archive" | sha256sum --check
    mv -- "$archive" "$target"
    ;;
  verify)
    printf '%s  %s\n' "$binary_sha" node_modules/canvas/build/Release/canvas.node | sha256sum --check
    node -e 'const c = require("canvas"); if (process.platform !== "linux" || process.arch !== "x64" || c.version !== process.argv[1]) process.exit(1); c.createCanvas(1, 1).toBuffer("image/png");' "$version"
    ;;
  *)
    echo 'Usage: canvas-prebuild.sh stage|verify' >&2
    exit 2
    ;;
esac
