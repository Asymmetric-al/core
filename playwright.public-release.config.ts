import { failureSummaryReporters } from "./scripts/verify/failure-summary-reporter.cjs";
import { defineConfig, devices } from "@playwright/test";

import { PUBLIC_RELEASE_PORT } from "./tests/e2e/helpers/public-release";
import { shouldReuseExistingServer } from "./tests/e2e/playwright-shared";

const BUILD_AND_START_TIMEOUT_MS = Number(
  process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT_MS || 1_200_000,
);

const releaseEnv: Record<string, string | undefined> = {
  ...process.env,
  E2E_AUTH_BYPASS: "false",
  SKIP_ENV_VALIDATION: undefined,
  EVE_BASE_URL: process.env.EVE_BASE_URL || "http://127.0.0.1:9",
  CORE_SERVE_UNDER_PATHS: undefined,
  PUBLIC_RELEASES_ENABLED: "true",
  NEXT_PUBLIC_DONOR_URL: `http://localhost:${PUBLIC_RELEASE_PORT}`,
};

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["**/public-release.spec.ts"],
  outputDir: "test-results/public-release",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    ...failureSummaryReporters(__dirname).map((file): [string] => [file]),
  ],
  use: {
    trace: "off",
    screenshot: "only-on-failure",
    navigationTimeout: 60_000,
    actionTimeout: 15_000,
  },
  projects: [{ name: "public-release", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `bun run --cwd apps/donor build && bun run --cwd apps/donor start -- --port ${PUBLIC_RELEASE_PORT} --hostname 127.0.0.1`,
    url: `http://127.0.0.1:${PUBLIC_RELEASE_PORT}/api/playwright-ready`,
    env: releaseEnv as Record<string, string>,
    reuseExistingServer: shouldReuseExistingServer(process.env),
    timeout: BUILD_AND_START_TIMEOUT_MS,
  },
});
