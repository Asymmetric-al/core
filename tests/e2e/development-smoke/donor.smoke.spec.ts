import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  assertNoErrorBanner,
  assertNoVisibleLoginPrompt,
  collectFailureEvidence,
  ensureAuthenticated,
} from "./helpers";

async function probeGivingHistoryIfLinked(page: Page) {
  const history = page.getByRole("link", {
    name: /donation history|giving history/i,
  });

  if (await history.count()) {
    await history.first().click();
    await page.waitForURL(/\/donor-dashboard\/history(\/|$)/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("heading", { name: /giving history/i }),
    ).toBeVisible();
    await assertNoErrorBanner(page);
  }
}

/**
 * Headless donor smoke flow against the development deployment.
 * Read-only navigation; no forms submitted, no data mutated.
 *
 * Project: development-donor (see playwright.development-smoke.config.ts).
 *
 * The donor app's `/` answers not found until organization sites are served;
 * the authenticated donor surface lives at `/donor-dashboard`. We `ensureAuthenticated` first
 * (handles the login flow if needed) then drive the dashboard directly.
 */

test.describe("development-donor smoke", () => {
  test.afterEach(async ({ page }, testInfo) => {
    await collectFailureEvidence(page, testInfo);
  });

  test("donor lands on /donor-dashboard with greeting + giving summary + updates", async ({
    page,
  }) => {
    // Donor `/` is no page of its own; drive auth via the protected
    // dashboard path so the /login redirect (with ?next=/donor-dashboard)
    // fires reliably. Positive auth marker: the dashboard greeting.
    await ensureAuthenticated(page, {
      targetPath: "/donor-dashboard",
      authenticatedMarker: (authenticatedPage) =>
        authenticatedPage.getByRole("heading", {
          name: /^welcome back(?:, .+)?$/i,
        }),
    });

    await expect(page).toHaveURL(/\/donor-dashboard(\/|$)/);
    await assertNoVisibleLoginPrompt(page);

    await expect(
      page.getByRole("heading", { name: /^welcome back(?:, .+)?$/i }).first(),
    ).toBeVisible();

    const givingSummary = page
      .getByRole("heading", { name: /^given in [0-9]{4}$/i })
      .first();

    await expect(givingSummary).toBeVisible();

    const updates = page
      .getByRole("heading", { name: "More updates", exact: true })
      .first();

    await expect(updates).toBeVisible();

    await assertNoErrorBanner(page);

    // Optional read-only nav probe: Giving History.
    await probeGivingHistoryIfLinked(page);
  });
});
