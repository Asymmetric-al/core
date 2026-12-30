import { randomBytes } from "node:crypto";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import release from "./playwright.public-release.config";
import { repositoryRoot } from "./playwright.root-dir.cjs";
import { authMailPorts } from "./scripts/e2e/auth-mail-ports.mjs";
import { builtInThisRun } from "./scripts/e2e/donor-build.mjs";
import {
  appSettings,
  localDatabase,
  localStackKeys,
  playwrightServerEnv,
} from "./scripts/e2e/server-env.mjs";
import { PUBLIC_RELEASE_PORT } from "./tests/e2e/helpers/public-release";
import { devServerCommand } from "./tests/e2e/playwright-shared";

const donor = release.webServer;

if (!donor || Array.isArray(donor)) {
  throw new Error("Expected one public release donor server.");
}

const build = path.join(repositoryRoot, "apps/donor/.next");

const prepare = builtInThisRun(path.join(build, "BUILD_ID"))
  ? ""
  : "bun run --cwd apps/donor build && ";

const outage = path.join(build, "refuse-auth");

process.env.PUBLIC_RELEASE_OUTAGE_FILE = outage;

const { admin } = authMailPorts();
const settings = appSettings();
const replay = localDatabase(process.env.PUBLIC_RELEASE_REPLAY_DB_URL);

const migrate =
  replay && new URL(replay).pathname === "/release_replay"
    ? "bun run cms:migrate && "
    : "";

export default defineConfig({
  ...release,
  testMatch: ["**/public-visitors.spec.ts"],
  outputDir: "test-results/public-release/visitors",
  webServer: [
    {
      ...donor,
      command: `${prepare}node --import ./tests/e2e/helpers/public-auth-outage.mjs node_modules/next/dist/bin/next start apps/donor --port ${PUBLIC_RELEASE_PORT}`,
      env: { ...donor.env, PUBLIC_RELEASE_OUTAGE_FILE: outage },
    },
    {
      command: migrate + devServerCommand("admin", admin, "localhost"),
      url: `http://127.0.0.1:${admin}/api/playwright-ready`,
      env: playwrightServerEnv({
        ...settings,
        ...localStackKeys(),
        E2E_AUTH_BYPASS: "false",
        SKIP_ENV_VALIDATION: "1",
        EVE_BASE_URL: "http://127.0.0.1:9",
        OPERATIONS_NAMES: `localhost:${admin}`,
        NODE_OPTIONS: "--dns-result-order=ipv4first",
        PAYLOAD_SECRET: randomBytes(32).toString("hex"),
        PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
        PAYLOAD_DATABASE_URI:
          replay ??
          settings.PAYLOAD_DATABASE_URI ??
          localDatabase(process.env.PUBLIC_RELEASE_E2E_DB_URL),
      }),
      reuseExistingServer: donor.reuseExistingServer,
      timeout: donor.timeout,
    },
  ],
});
