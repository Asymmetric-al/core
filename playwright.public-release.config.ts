import { randomBytes } from "node:crypto";

import { defineConfig, devices } from "@playwright/test";
import type { PlaywrightTestConfig } from "@playwright/test";

import { repositoryRoot } from "./playwright.root-dir.cjs";
import { failureSummaryReporters } from "./scripts/verify/failure-summary-reporter.cjs";

import {
  JOURNEY_PUBLISHABLE_KEY,
  TURNSTILE_TEST_KEYS,
} from "./tests/e2e/helpers/guest-giving";
import { PUBLIC_RELEASE_PORT } from "./tests/e2e/helpers/public-release";
import { shouldReuseExistingServer } from "./tests/e2e/playwright-shared";

const BUILD_AND_START_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 1_200_000,
);

type PlaywrightWebServerEnv = NonNullable<
  Extract<PlaywrightTestConfig["webServer"], { command: string }>["env"]
>;

const releaseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  E2E_AUTH_BYPASS: "false",
  SKIP_ENV_VALIDATION: undefined,
  EVE_BASE_URL: process.env.EVE_BASE_URL || "http://127.0.0.1:9",
  CORE_SERVE_UNDER_PATHS: undefined,
  PUBLIC_RELEASES_ENABLED: "true",
  EXPOSE_TESTING_API: "1",
  VERCEL_ENV: "preview",
  FRONT_STAMP_KEY:
    process.env.FRONT_STAMP_KEY || randomBytes(32).toString("hex"),
  NEXT_PUBLIC_DONOR_URL: `http://localhost:${PUBLIC_RELEASE_PORT}`,
  GUEST_GIVING_ENABLED: "true",
  TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: JOURNEY_PUBLISHABLE_KEY,
  STRIPE_SECRET_KEY: "",
  STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: "",
};

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["**/public-release.spec.ts", "**/public-site-frames.spec.ts"],
  outputDir: "test-results/public-release",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    ...failureSummaryReporters(repositoryRoot).map((file): [string] => [file]),
  ],
  use: {
    trace: "off",
    screenshot: "only-on-failure",
    navigationTimeout: 60_000,
    actionTimeout: 15_000,
  },
  projects: [{ name: "public-release", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `bun run --cwd apps/donor build && node tests/e2e/helpers/stage-optimizer-image.mjs && bun run --cwd apps/donor start -- --port ${PUBLIC_RELEASE_PORT}`,
    url: `http://127.0.0.1:${PUBLIC_RELEASE_PORT}/api/playwright-ready`,
    env: releaseEnv as PlaywrightWebServerEnv,
    reuseExistingServer: shouldReuseExistingServer(process.env),
    timeout: BUILD_AND_START_TIMEOUT_MS,
  },
});
