import { expect, test } from "@playwright/test";

test("the public pages' own not-found page, where a missing file under /maplibre/ reaches it, leads to the donor portal", async ({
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

test("a mistyped address on Core's own name answers 404 with the application's not-found page, which leads home", async ({
  page,
}) => {
  for (const address of [
    "/missing-public-page-fixture.json",
    "/missing-public-page-fixture",
    "/help/not-found",
  ]) {
    const response = await page.goto(address);
    expect(response?.status(), address).toBe(404);
    expect(response?.request().redirectedFrom(), address).toBeNull();
    await expect(page, address).toHaveTitle("Not Found | Give Hope");
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Page not found" }),
      address,
    ).toBeVisible();
  }

  const home = page
    .getByRole("main")
    .getByRole("link", { name: "Go to the home page" });

  await expect(home).toHaveAttribute("href", "/");
  await home.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/(?:login|donor-dashboard)(?:[/?]|$)/);
});
