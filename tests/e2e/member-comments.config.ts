import { readFileSync } from "node:fs";
import path from "node:path";

import { defineConfig } from "@playwright/test";

import { repositoryRoot } from "../../playwright.root-dir.cjs";
import { authMailPorts } from "../../scripts/e2e/auth-mail-ports.mjs";
import {
  appSettings,
  localStackKeys,
  playwrightServerEnv,
} from "../../scripts/e2e/server-env.mjs";
import { readAuthMailEnv } from "./helpers/auth-mail";
import { requireDisposableDatabase } from "../../scripts/lib/environment-marker.mjs";

const workdir = process.env.AUTH_MAIL_SUPABASE_WORKDIR;

if (
  !workdir ||
  !/^project_id = "core-comments-[a-z0-9-]+"$/mu.test(
    readFileSync(path.join(workdir, "supabase/config.toml"), "utf-8"),
  )
) {
  throw new Error(
    "Set AUTH_MAIL_SUPABASE_WORKDIR to a dedicated core-comments-* stack.",
  );
}

const stack = readAuthMailEnv();

if (!stack?.dbUrl) {
  throw new Error("Use the local test:e2e:auth-mail runner with this config.");
}

const databaseUrl = stack.dbUrl;

requireDisposableDatabase({
  databaseUrl,
  psqlBin: "psql",
  action: "rehearse member comments on",
});

const ports = authMailPorts();
const surfaces = Object.entries(ports);

if (
  new Set(Object.values(ports)).size !== surfaces.length ||
  surfaces.some(
    ([, port]) => !Number.isInteger(port) || port < 1024 || port > 65_535,
  )
) {
  throw new Error("Use three distinct unprivileged app ports.");
}

export default defineConfig({
  testDir: ".",
  testMatch: "member-comments.rehearsal.ts",
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 60_000 },
  reporter: "list",
  outputDir: "../../test-results/member-comments",
  use: { trace: "off", screenshot: "off", video: "off", actionTimeout: 60_000 },
  webServer: surfaces.map(([app, port]) => ({
    cwd: repositoryRoot,
    command: `bun run --cwd apps/${app} dev:playwright -- --port ${port} --hostname localhost`,
    url: `http://127.0.0.1:${port}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "ignore",
    stderr: "ignore",
    env: playwrightServerEnv({
      ...appSettings(),
      ...localStackKeys(),
      NODE_OPTIONS: "--dns-result-order=ipv4first",
      NEXT_TELEMETRY_DISABLED: "1",
      SKIP_ENV_VALIDATION: "1",
      E2E_AUTH_BYPASS: "false",
      EVE_BASE_URL: "http://127.0.0.1:9",
      PAYLOAD_DATABASE_URI: databaseUrl,
      PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
      OPERATIONS_NAMES: app === "admin" ? `localhost:${port}` : "",
    }),
  })),
});
