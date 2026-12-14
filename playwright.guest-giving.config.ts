import { defineConfig, devices } from "@playwright/test";
import type { PlaywrightTestConfig } from "@playwright/test";

import { repositoryRoot } from "./playwright.root-dir.cjs";
import { failureSummaryReporters } from "./scripts/verify/failure-summary-reporter.cjs";

import {
  GUEST_GIVING_PORTS,
  JOURNEY_PUBLISHABLE_KEY,
  TURNSTILE_TEST_KEYS,
} from "./tests/e2e/helpers/guest-giving";

const LEVEL_2 = process.env.GIVING_STRIPE_TEST_PROOF === "1";

const BUILD_AND_START_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 1_200_000,
);

const IPV4_FIRST = [
  process.env.NODE_OPTIONS?.trim(),
  "--dns-result-order=ipv4first",
]
  .filter(Boolean)
  .join(" ");

function builtServerCommand(app: string, port: number, hostname: string) {
  return `bun run --cwd apps/${app} build && bun run --cwd apps/${app} start -- --port ${port} --hostname ${hostname}`;
}

type PlaywrightWebServerEnv = NonNullable<
  Extract<PlaywrightTestConfig["webServer"], { command: string }>["env"]
>;

const givingEnv: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: IPV4_FIRST,
  E2E_AUTH_BYPASS: "false",
  SKIP_ENV_VALIDATION: undefined,
  EVE_BASE_URL: process.env.EVE_BASE_URL || "http://127.0.0.1:9",
  CORE_SERVE_UNDER_PATHS: undefined,
  GUEST_GIVING_ENABLED: "true",
  NEXT_PUBLIC_DONOR_URL: `http://localhost:${GUEST_GIVING_PORTS.donor}`,
  TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: LEVEL_2
    ? process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
    : JOURNEY_PUBLISHABLE_KEY,
  STRIPE_SECRET_KEY: LEVEL_2 ? process.env.STRIPE_SECRET_KEY : "",
  STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: LEVEL_2
    ? process.env.STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET
    : "",
  RESEND_BASE_URL: `http://127.0.0.1:${process.env.GUEST_GIVING_MAIL_PORT || 3167}`,
  RESEND_ENCRYPTION_KEY: process.env.GUEST_GIVING_RESEND_ENCRYPTION_KEY,
};

if (!process.env.PAYLOAD_DATABASE_URI && process.env.GUEST_GIVING_E2E_DB_URL) {
  givingEnv.PAYLOAD_DATABASE_URI = process.env.GUEST_GIVING_E2E_DB_URL;
}

const adminEnv: NodeJS.ProcessEnv = {
  ...givingEnv,
  OPERATIONS_NAMES: `localhost:${GUEST_GIVING_PORTS.admin}`,
};

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["**/guest-giving.spec.ts"],
  outputDir: "test-results/guest-giving",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  maxFailures: LEVEL_2 ? 0 : 50,
  timeout: LEVEL_2 ? 900_000 : 300_000,
  expect: { timeout: LEVEL_2 ? 120_000 : 30_000 },
  reporter: [
    ["list"],
    ...failureSummaryReporters(repositoryRoot).map((file): [string] => [file]),
  ],
  use: {
    trace: "off",
    screenshot: "only-on-failure",
    navigationTimeout: LEVEL_2 ? 300_000 : 60_000,
    actionTimeout: LEVEL_2 ? 120_000 : 30_000,
  },
  projects: [{ name: "guest-giving", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: builtServerCommand(
        "donor",
        GUEST_GIVING_PORTS.donor,
        "localhost",
      ),
      url: `http://127.0.0.1:${GUEST_GIVING_PORTS.donor}/api/playwright-ready`,
      env: givingEnv as PlaywrightWebServerEnv,
      reuseExistingServer: false,
      timeout: BUILD_AND_START_TIMEOUT_MS,
    },
    ...(LEVEL_2
      ? [
          {
            command: builtServerCommand(
              "admin",
              GUEST_GIVING_PORTS.admin,
              "localhost",
            ),
            url: `http://127.0.0.1:${GUEST_GIVING_PORTS.admin}/api/playwright-ready`,
            env: adminEnv as PlaywrightWebServerEnv,
            reuseExistingServer: false,
            timeout: BUILD_AND_START_TIMEOUT_MS,
          },
        ]
      : []),
  ],
});
