import { expect, test } from "@playwright/test";

test("the public not-found page leads to the donor portal", async ({
  page,
}) => {
  await page.goto("/maplibre/missing-public-page-fixture");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  const portal = main.getByRole("link", { name: "Go to the donor portal" });
  await expect(portal).toHaveAttribute("href", "/donor-dashboard");
  await portal.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/(?:login|donor-dashboard)(?:[/?]|$)/);
});
