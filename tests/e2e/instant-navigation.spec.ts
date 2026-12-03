import { instant } from "@next/playwright";
import { expect, test } from "@playwright/test";

/**
 * Instant Navigation guards (Next.js Cache Components + Partial Prefetching)
 * for the donor public site, per `instant-nav.rig.md`.
 *
 * An `instant()` verdict is only trustworthy against a production build with
 * the testing API exposed (`EXPOSE_TESTING_API=1`); `next dev` neither
 * prefetches nor locks reliably. The suite therefore self-skips unless the
 * rig is running (`INSTANT_NAV_RIG=1`) so dev-server CI jobs never record a
 * vacuous pass.
 */
const rigActive = process.env.INSTANT_NAV_RIG === "1";

test.describe("Instant navigation (donor public site)", () => {
  test.skip(
    !rigActive,
    "Requires the production instant-nav rig (see instant-nav.rig.md)",
  );

  /**
   * Self-validating guard (worker profile has genuinely deferred content):
   * under the lock the profile shell must commit while the request-time
   * giving widget stays gated, then stream in after release. This also proves
   * the instant() lock engages on this rig — if the testing API were missing,
   * the "Give $" button would already be present under the lock.
   */
  test("initial load of a worker profile commits the profile shell and defers giving data under instant()", async ({
    baseURL,
    page,
  }) => {
    const url = new URL("/workers/miss-001", baseURL).toString();

    await instant(
      page,
      async () => {
        await page.goto(url);
        await expect(
          page.getByTestId("worker-profile-route-shell"),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { level: 1, name: /miller/i }),
        ).toBeVisible();
        await expect(page.getByRole("link", { name: /^give \$/i })).toHaveCount(
          0,
        );
      },
      { baseURL: new URL(url).origin },
    );

    await expect(page.getByRole("link", { name: /^give \$/i })).toBeVisible();
  });
});
