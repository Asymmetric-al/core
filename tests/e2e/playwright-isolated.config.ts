import { defineConfig } from "@playwright/test";

// Real React components with synthetic boundaries: no live server, credentials,
// external provider calls, or authenticated fixtures are loaded by this config.
export default defineConfig({
  testDir: ".",
  testMatch: [
    "missionary-dashboard-charts.spec.ts",
    "donor-wallet-layout.spec.ts",
    "data-table-accessibility.spec.ts",
    "follow-up-cards.spec.ts",
    "popover-positioning.spec.ts",
    "combobox-list-end.spec.ts",
    "repeated-navigation-skip-link.spec.ts",
    "staff-session-ended-notice.spec.ts",
    "react-cleanup-contributions.spec.ts",
    "react-cleanup-grid.spec.ts",
    "react-cleanup-memory.spec.ts",
    "ui-sdk-rating.spec.ts",
    "ui-sdk-pattern-conformance.spec.ts",
    "ui-sdk-shortcut-help.spec.ts",
    "ui-sdk-sortable-list.spec.ts",
    "ui-sdk-step-file-status-tasks.spec.ts",
    "ui-sdk-web-studio-column-order.spec.ts",
  ],
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    browserName: "chromium",
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  outputDir: "../../.reference/react-cleanup-browser-results",
});
