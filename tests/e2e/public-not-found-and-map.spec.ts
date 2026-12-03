import { expect, test } from "@playwright/test";

test("a missing public page leads to the donor portal", async ({ page }) => {
  await page.goto("/missing-public-page-fixture");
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

test("the map heading stays above the footer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/where-we-work");
  const main = page.getByRole("main");
  const heading = main.getByRole("heading", { name: "Where we work" });
  await expect(heading).toBeVisible();
  const map = await main.boundingBox();
  const footer = await page.getByRole("contentinfo").boundingBox();
  expect(map!.height).toBeGreaterThan(0);
  expect(footer!.y).toBeGreaterThanOrEqual(map!.y + map!.height - 1);
});
