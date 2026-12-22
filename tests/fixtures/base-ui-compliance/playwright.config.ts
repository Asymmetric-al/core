import path from "node:path";

import { defineConfig } from "@playwright/test";

import { playwrightServerEnv } from "../../../scripts/e2e/server-env.mjs";

const repositoryRoot = "../../..";

export function baseUiCompliancePort(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const configured = env.BASE_UI_COMPLIANCE_PORT?.trim();

  if (!configured) {
    return 5198;
  }

  if (!/^[1-9]\d*$/.test(configured) || Number(configured) > 65_535) {
    throw new Error(
      `BASE_UI_COMPLIANCE_PORT must be a TCP port (1-65535), not ${configured}`,
    );
  }

  return Number(configured);
}

const port = baseUiCompliancePort();
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./specs",
  outputDir: path.join(
    repositoryRoot,
    "test-results/base-ui-compliance/playwright",
  ),
  timeout: 45_000,
  // Keep the full four-project browser matrix within a bounded suite budget.
  globalTimeout: 600_000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  workers: 2,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder: path.join(
          repositoryRoot,
          "test-results/base-ui-compliance/report",
        ),
        open: "never",
      },
    ],
  ],
  use: {
    browserName: "chromium",
    baseURL,
    hasTouch: true,
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-light",
      use: {
        viewport: { width: 1280, height: 844 },
        colorScheme: "light",
        contextOptions: { reducedMotion: "no-preference" },
      },
    },
    {
      name: "mobile-light",
      use: {
        viewport: { width: 390, height: 844 },
        colorScheme: "light",
        contextOptions: { reducedMotion: "no-preference" },
      },
    },
    {
      name: "desktop-dark-reduced",
      use: {
        viewport: { width: 1280, height: 844 },
        colorScheme: "dark",
        contextOptions: { reducedMotion: "reduce" },
      },
    },
    {
      name: "mobile-dark-reduced",
      use: {
        viewport: { width: 390, height: 844 },
        colorScheme: "dark",
        contextOptions: { reducedMotion: "reduce" },
      },
    },
  ],
  webServer: {
    command: `node tests/fixtures/base-ui-compliance/server.mjs ${port}`,
    cwd: repositoryRoot,
    env: playwrightServerEnv(),
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
  },
});
