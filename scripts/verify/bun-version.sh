#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if ! bun_version="$(bun --version)"; then
  echo "error: bun is not installed or not on PATH." >&2
  exit 1
fi
exec node "$REPO_ROOT/scripts/verify/bun-version.mjs" --shell-version "$bun_version"
