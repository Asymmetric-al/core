import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

async function gotoStableRoute(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("domcontentloaded");

  if ((await page.getByRole("heading", { name: "404" }).count()) > 0) {
    await page.goto(path);
    await page.waitForLoadState("domcontentloaded");
  }

  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    if ("fonts" in document) {
      await document.fonts.ready;
    }
  });

  await expect(page.getByRole("heading", { name: "404" })).toHaveCount(0);
  await expect(page.locator("#__next_error__")).toHaveCount(0);
}

test.describe("Accessibility Tests", () => {
  test("A public page should have no critical accessibility violations", async ({
    page,
  }) => {
    await gotoStableRoute(page, "/privacy");
    await expect(
      page.getByRole("heading", { level: 1, name: "Privacy Policy" }),
    ).toBeVisible();

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    const criticalViolations = accessibilityScanResults.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );

    if (criticalViolations.length > 0) {
      console.log(
        "Critical A11y Violations:",
        JSON.stringify(criticalViolations, null, 2),
      );
    }

    expect(criticalViolations).toHaveLength(0);
  });

  test("Login page should be accessible", async ({ page }) => {
    await gotoStableRoute(page, "/login");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();

    const criticalViolations = accessibilityScanResults.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );

    expect(criticalViolations).toHaveLength(0);
  });

  test("Register page should be accessible", async ({ page }) => {
    await gotoStableRoute(page, "/register");
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("heading", {
        name: /Create Account|Create Donor Account|Registration unavailable/i,
      }),
    ).toBeVisible();

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();

    const criticalViolations = accessibilityScanResults.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );

    expect(criticalViolations).toHaveLength(0);
  });

  test("Checkout page should be accessible", async ({ page }) => {
    const session = await installDemoSessionInBrowser(page, "donor");
    test.skip(
      !session.ok,
      `Donor demo session unavailable: POST /api/auth/demo-account returned ${session.status}.`,
    );
    await gotoStableRoute(
      page,
      "/checkout?amount=25&missionary_id=20000000-0000-0000-0000-000000000001",
    );
    await expect(
      page.getByRole("heading", { name: "Give", exact: true }),
    ).toBeVisible();

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    const criticalViolations = accessibilityScanResults.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );

    expect(criticalViolations).toHaveLength(0);
  });

  test("All forms should have proper labels", async ({ page }) => {
    await gotoStableRoute(page, "/login");
    await page.waitForLoadState("networkidle");
    await expect(page.locator("form")).toHaveCount(1);

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2a"])
      .analyze();

    const labelViolations = accessibilityScanResults.violations.filter(
      (v) => v.id === "label" || v.id === "label-title-only",
    );

    expect(labelViolations).toHaveLength(0);
  });

  test("Color contrast should meet WCAG AA standards", async ({ page }) => {
    await gotoStableRoute(page, "/privacy");

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(["wcag2aa"])
      .analyze();

    const contrastViolations = accessibilityScanResults.violations.filter(
      (v) => v.id === "color-contrast",
    );

    if (contrastViolations.length > 0) {
      console.log(
        "Contrast violations:",
        JSON.stringify(contrastViolations, null, 2),
      );
    }

    expect(contrastViolations).toHaveLength(0);
  });
});
