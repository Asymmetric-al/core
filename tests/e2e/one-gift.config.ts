import { defineConfig, devices } from "@playwright/test";

import { repositoryRoot } from "../../playwright.root-dir.cjs";
import {
  appSettings,
  localDatabase,
  localStackKeys,
  playwrightServerEnv,
} from "../../scripts/e2e/server-env.mjs";
import { failureSummaryReporters } from "../../scripts/verify/failure-summary-reporter.cjs";

import {
  JOURNEY_PUBLISHABLE_KEY,
  TURNSTILE_TEST_KEYS,
} from "./helpers/guest-giving";
import {
  ONE_GIFT_PORTS,
  providerValues,
  requiredSetting,
  REROUTE,
} from "./helpers/one-gift/settings";

const BUILD_AND_START_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 1_500_000,
);

const settings = appSettings();
const donorUrl = `http://localhost:${ONE_GIFT_PORTS.donor}`;

const values = {
  ...settings,
  ...localStackKeys(),
  ...providerValues(),
  NODE_OPTIONS: "--dns-result-order=ipv4first",
  NEXT_TELEMETRY_DISABLED: "1",
  E2E_AUTH_BYPASS: "false",
  SKIP_ENV_VALIDATION: undefined,
  EVE_BASE_URL: "http://127.0.0.1:9",
  CORE_SERVE_UNDER_PATHS: undefined,
  GUEST_GIVING_ENABLED: "true",
  PUBLIC_RELEASES_ENABLED: "true",
  FRONT_STAMP_KEY: requiredSetting("ONE_GIFT_SEALING_KEY"),
  NEXT_PUBLIC_DONOR_URL: donorUrl,
  TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: JOURNEY_PUBLISHABLE_KEY,
  OPERATIONS_NAMES: undefined,
  PAYLOAD_DATABASE_URI: localDatabase(requiredSetting("ONE_GIFT_DB_URL")),
};

const servers = [
  { app: "donor", ready: "/api/playwright-ready", env: {} },
  {
    app: "admin",
    ready: "/api/playwright-ready",
    env: {
      OPERATIONS_NAMES: `localhost:${ONE_GIFT_PORTS.admin}`,
      PAYLOAD_SECRET: requiredSetting("ONE_GIFT_PAYLOAD_SECRET"),
    },
  },
  { app: "missionary", ready: "/login", env: {} },
] as const;

const built = process.env.ONE_GIFT_REUSE_BUILDS === "1";

function command(app: (typeof servers)[number]["app"]) {
  const start = `NODE_OPTIONS="$NODE_OPTIONS --import=${REROUTE}" bun run --cwd apps/${app} start -- --port ${ONE_GIFT_PORTS[app]} --hostname localhost`;

  return built ? start : `bun run --cwd apps/${app} build && ${start}`;
}

export default defineConfig({
  testDir: ".",
  testMatch: ["one-gift.journey.ts"],
  outputDir: "../../test-results/one-gift",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  reporter: [
    ["list"],
    ["./helpers/one-gift/nothing-skipped.ts"],
    ...failureSummaryReporters(repositoryRoot).map((file): [string] => [file]),
  ],
  use: {
    ...devices["Desktop Chrome"],
    channel: process.env.ONE_GIFT_CHROME === "1" ? "chrome" : undefined,
    trace: "off",
    screenshot: "only-on-failure",
    navigationTimeout: 60_000,
    actionTimeout: 30_000,
  },
  projects: [{ name: "one-gift" }],
  webServer: servers.map(({ app, ready, env }) => ({
    command: command(app),
    cwd: repositoryRoot,
    url: `http://127.0.0.1:${ONE_GIFT_PORTS[app]}${ready}`,
    env: playwrightServerEnv({ ...values, ...env }),
    reuseExistingServer: false,
    stdout: "pipe" as const,
    timeout: BUILD_AND_START_TIMEOUT_MS,
  })),
});
