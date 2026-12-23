#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

apps=()
while [[ $# -gt 0 && "$1" != "--" ]]; do
  case "$1" in
    admin | donor | missionary) apps+=("$1") ;;
    *)
      echo "Unknown app: $1 (admin, donor or missionary)" >&2
      exit 2
      ;;
  esac
  shift
done
[[ "${1:-}" == "--" ]] && shift
[[ ${#apps[@]} -gt 0 ]] || apps=(admin missionary donor)

stub_port="${CONTENT_POLICY_STUB_PORT:-24599}"
error_port="${CONTENT_POLICY_ERROR_PORT:-24598}"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill -TERM -- "-$pid" 2>/dev/null || true; done
}
trap cleanup EXIT

assert_port_free() {
  local port="$1"
  node -e '
    const net = require("node:net");
    const port = Number(process.argv[1]);
    const check = (host) => new Promise((resolve, reject) => {
      const server = net.createServer();
      server.unref();
      server.once("error", (err) => {
        if (err && (err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT")) {
          resolve();
          return;
        }
        reject(err);
      });
      server.listen(port, host, () => server.close(() => resolve()));
    });
    Promise.all([check("127.0.0.1"), check("::1")]).catch((err) => {
      console.error(`Port ${port} is already in use: ${err.message}`);
      process.exit(1);
    });
  ' "$port"
}

wait_for() {
  local url="$1"
  local pid="${2:-}"
  for _ in $(seq 1 300); do
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo "Process ${pid} exited before answering at ${url}" >&2
      return 1
    fi
    if curl -s -o /dev/null --max-time 30 "$url"; then
      if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
        echo "Process ${pid} exited after readiness probe at ${url}" >&2
        return 1
      fi
      return 0
    fi
    sleep 1
  done
  echo "Nothing answered at $url" >&2
  return 1
}

assert_port_free "$stub_port"
SUPABASE_STUB_PORT="$stub_port"   SUPABASE_STUB_AVATAR_URL="http://127.0.0.1:${stub_port}/storage/v1/object/public/profiles/avatars/content-policy-proof.png"   setsid node tests/e2e/fixtures/supabase-stub.mjs &
supabase_stub_pid="$!"
pids+=("$supabase_stub_pid")
wait_for "http://127.0.0.1:${stub_port}/" "$supabase_stub_pid"

assert_port_free "$error_port"
CONTENT_POLICY_ERROR_PORT="$error_port" setsid node tests/e2e/fixtures/error-ingest-stub.mjs &
error_stub_pid="$!"
pids+=("$error_stub_pid")
wait_for "http://127.0.0.1:${error_port}/received" "$error_stub_pid"

export CORE_SERVE_UNDER_PATHS=0
export NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:${stub_port}"
export NEXT_PUBLIC_SUPABASE_ANON_KEY=stub-anon-key
export E2E_SUPABASE_STUB_URL="http://127.0.0.1:${stub_port}"
export NEXT_PUBLIC_SENTRY_DSN="http://proof@127.0.0.1:${error_port}/1"
unset VERCEL_ENV
export EVE_BASE_URL=http://127.0.0.1:9 PLAYWRIGHT_REUSE_EXISTING_SERVER=1
export PAYLOAD_SECRET="${PAYLOAD_SECRET:-content-policy-e2e-payload-secret}"
export PDF_STUDIO_NATIVE_BUILDER_ENABLED=true
export NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED=true
app_server=--app-server=CORE_SERVE_UNDER_PATHS,NEXT_PUBLIC_SENTRY_DSN,PDF_STUDIO_NATIVE_BUILDER_ENABLED,NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED
front_server="${app_server},FRONT_ADMIN_ORIGIN,FRONT_MISSIONARY_ORIGIN,FRONT_STAMP_KEY"

status=0
for app in "${apps[@]}"; do
  case "$app" in
    admin)
      port="${CONTENT_POLICY_ADMIN_PORT:-24632}"
      base_var=PLAYWRIGHT_ADMIN_BASE_URL
      ready=/login
      ;;
    missionary)
      port="${CONTENT_POLICY_MISSIONARY_PORT:-24642}"
      base_var=PLAYWRIGHT_MISSIONARY_BASE_URL
      ready=/login
      ;;
    donor)
      port="${CONTENT_POLICY_DONOR_PORT:-24652}"
      base_var=PLAYWRIGHT_DONOR_BASE_URL
      ready=/
      ;;
  esac
  echo "==> ${app}: production build against the Supabase stub"
  rm -rf "apps/${app}/.next" packages/eve-runtime/.eve
  if ! node scripts/run-with-ci-env.mjs "$app_server" -- bun run --cwd "apps/${app}" build; then
    status=1
    continue
  fi
  if ! assert_port_free "$port"; then
    status=1
    continue
  fi
  NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--dns-result-order=ipv4first" \
    setsid node scripts/run-with-ci-env.mjs "$app_server" -- bun run --cwd "apps/${app}" start -- \
    --port "$port" --hostname localhost &
  server=$!
  pids+=("$server")
  if ! wait_for "http://localhost:${port}${ready}" "$server"; then
    kill -TERM -- "-$server" 2>/dev/null || true
    status=1
    continue
  fi
  if ! env "${base_var}=http://localhost:${port}" \
    node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test \
    -c "playwright.${app}.config.ts" tests/e2e/content-policy.spec.ts \
    --project="${app}-boneyard" --retries=0 --workers=1 "$@"; then
    status=1
  fi
  kill -TERM -- "-$server" 2>/dev/null || true
done

if printf '%s\n' "${apps[@]}" | grep -qx "donor"; then
  dashboard_stub_port="${CONTENT_POLICY_DASHBOARD_STUB_PORT:-24597}"
  donor_front_port="${CONTENT_POLICY_DONOR_FRONT_PORT:-24653}"
  if assert_port_free "$dashboard_stub_port" && assert_port_free "$donor_front_port"; then
    setsid node -e '
      const http = require("node:http");
      const port = Number(process.argv[1]);
      http.createServer((req, res) => {
        if (req.url === "/admin/_next/static/chunks/proof.js") {
          res.writeHead(200, { "content-type": "application/javascript" });
          res.end("export const surface = \"admin-static-proof\";");
          return;
        }
        if (req.url === "/missionary/_next/static/chunks/proof.js") {
          res.writeHead(200, { "content-type": "application/javascript" });
          res.end("export const surface = \"missionary-static-proof\";");
          return;
        }
        if (req.url === "/") {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("ok");
          return;
        }
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      }).listen(port, "127.0.0.1");
    ' "$dashboard_stub_port" &
    dashboard_stub_pid="$!"
    pids+=("$dashboard_stub_pid")
    if wait_for "http://127.0.0.1:${dashboard_stub_port}/" "$dashboard_stub_pid"; then
      echo "==> donor (CORE_SERVE_UNDER_PATHS=1): production build for front-prefixed Service-Worker refusal"
      rm -rf "apps/donor/.next"
      if env CORE_SERVE_UNDER_PATHS=1 \
        FRONT_ADMIN_ORIGIN="http://127.0.0.1:${dashboard_stub_port}" \
        FRONT_MISSIONARY_ORIGIN="http://127.0.0.1:${dashboard_stub_port}" \
        FRONT_STAMP_KEY="content-policy-front-stamp-key-0123456789" \
        node scripts/run-with-ci-env.mjs "$front_server" -- bun run --cwd apps/donor build; then
        NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--dns-result-order=ipv4first" \
          CORE_SERVE_UNDER_PATHS=1 \
          FRONT_ADMIN_ORIGIN="http://127.0.0.1:${dashboard_stub_port}" \
          FRONT_MISSIONARY_ORIGIN="http://127.0.0.1:${dashboard_stub_port}" \
          FRONT_STAMP_KEY="content-policy-front-stamp-key-0123456789" \
          setsid node scripts/run-with-ci-env.mjs "$front_server" -- bun run --cwd apps/donor start -- \
          --port "$donor_front_port" --hostname localhost &
        donor_front_server=$!
        pids+=("$donor_front_server")
        if wait_for "http://localhost:${donor_front_port}/" "$donor_front_server"; then
          if ! env CORE_SERVE_UNDER_PATHS=1 \
            PLAYWRIGHT_DONOR_BASE_URL="http://localhost:${donor_front_port}" \
            node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test \
            -c playwright.donor.config.ts tests/e2e/content-policy.spec.ts \
            --project=donor-boneyard -g "refuses Service-Worker requests on static assets and redirects with 403" \
            --retries=0 --workers=1 "$@"; then
            status=1
          fi
        else
          status=1
        fi
        kill -TERM -- "-$donor_front_server" 2>/dev/null || true
      else
        status=1
      fi
    else
      status=1
    fi
    kill -TERM -- "-$dashboard_stub_pid" 2>/dev/null || true
  else
    status=1
  fi
fi
exit "$status"
