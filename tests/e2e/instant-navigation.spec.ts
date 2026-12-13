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

  test("initial load of sign-in on the way to a gift commits the loading shell and holds the request-time screen under instant(); a rig without the testing API would show the heading under the lock", async ({
    baseURL,
    page,
  }) => {
    const url = new URL(
      "/login?next=%2Fcheckout%3Fmissionary_id%3D20000000-0000-0000-0000-000000000001",
      baseURL,
    ).toString();

    const heading = page.getByRole("heading", { name: "Sign In" });
    const giftLine = page.getByText(/sign in to finish your gift/i);

    await instant(
      page,
      async () => {
        await page.goto(url);
        await expect(
          page.getByRole("status", { name: "Loading sign-in" }),
        ).toBeVisible();
        await expect(heading).toHaveCount(0);
        await expect(giftLine).toHaveCount(0);
      },
      { baseURL: new URL(url).origin },
    );

    await expect(heading).toBeVisible();
    await expect(giftLine).toBeVisible();
  });
});
