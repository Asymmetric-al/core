import { defineConfig } from "@playwright/test";

import { repositoryRoot } from "../../playwright.root-dir.cjs";
import release from "../../playwright.public-release.config";

const server = release.webServer;

if (!server || Array.isArray(server)) {
  throw new Error("Expected one public release donor server.");
}

export default defineConfig({
  ...release,
  testDir: ".",
  outputDir: "../../test-results/tp3",
  testMatch: "local.spec.ts",
  timeout: 180_000,
  webServer: {
    ...server,
    cwd: repositoryRoot,
    reuseExistingServer: false,
  },
});
