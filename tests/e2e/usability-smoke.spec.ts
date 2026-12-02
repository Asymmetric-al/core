import { expect, test, type Page } from "@playwright/test";

import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDonorPhotoFixture } from "./helpers/donor-photo";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

async function installDemoDonorSession(page: Page) {
  const { ok, status } = await installDemoSessionInBrowser(page, "donor");
  expect(ok, `donor demo session failed (${status})`).toBeTruthy();
}

test.describe("Donor usability smoke", () => {
  test("home page loads with the primary giving CTA", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(page.locator("#hero-heading")).toBeVisible();
    await expect(
      page.getByRole("link", { name: /give now|donate|support/i }).first(),
    ).toBeVisible();
  });

  test("desktop navigation links keep their click targets when fonts arrive", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let releaseFonts!: () => void;
    const fontsReleased = new Promise<void>((resolve) => {
      releaseFonts = resolve;
    });
    await page.route("**/*.woff2", async (route) => {
      await fontsReleased;
      await route.continue();
    });

    try {
      await page.goto("/faq", { waitUntil: "domcontentloaded" });
      const navigation = page.getByRole("navigation", {
        name: "Main navigation",
        exact: true,
      });
      const links = navigation.getByRole("link");
      await expect(links).toHaveCount(6);
      for (const link of await links.all()) await expect(link).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.fonts.status))
        .toBe("loading");
      const before = await Promise.all(
        (await links.all()).map((link) => link.boundingBox()),
      );
      expect(before.every(Boolean)).toBe(true);
      releaseFonts();
      await page.evaluate(() => document.fonts.ready);
      const after = await Promise.all(
        (await links.all()).map((link) => link.boundingBox()),
      );
      expect(after.slice(1)).toEqual(before.slice(1));
    } finally {
      releaseFonts();
    }
  });

  test("login page renders the shared auth screen", async ({ page }) => {
    await page.goto("/login");

    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /sign in|demo access/i }).first(),
    ).toBeVisible();
  });

  test("demo auth availability endpoint exposes donor access", async ({
    request,
  }) => {
    const response = await request.get("/api/auth/demo-account");

    expect(response.ok()).toBeTruthy();

    const roles = getDemoRoleMap(await response.json());

    expect(roles?.donor).toBe(true);
  });

  test("short donor content keeps the footer below the first viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1200 });
    await installDemoDonorSession(page);
    await page.route(
      (url) => url.pathname === "/api/posts",
      (route) => route.fulfill({ json: { posts: [] } }),
    );
    await page.goto("/donor-dashboard/feed", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "No updates yet" }),
    ).toBeVisible();

    const footer = page.getByRole("contentinfo");
    await expect(footer).not.toBeInViewport();
    const privacy = footer.getByRole("link", { name: "Privacy", exact: true });
    await privacy.scrollIntoViewIfNeeded();
    await expect(privacy).toBeInViewport();
  });

  test("authenticated donor settings page renders avatar upload controls", async ({
    page,
  }) => {
    await installDemoDonorSession(page);
    await installDonorPhotoFixture(page);
    await page.goto("/donor-dashboard/settings");

    await expect(
      page.getByRole("heading", { name: "Photo", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Change photo", exact: true }),
    ).toBeEnabled();
    const remove = page.getByRole("button", { name: "Remove", exact: true });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(
      page.getByRole("button", { name: "Upload photo", exact: true }),
    ).toBeEnabled();
    await expect(remove).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save changes", exact: true }),
    ).toBeVisible();
  });
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`directory controls stay in place when clearing becomes available at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/workers", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => document.fonts.ready);
    const search = page.getByRole("textbox", { name: /search missionaries/i });
    const focus = page.getByRole("button", { name: /^(?:mission )?focus\b/i });
    const region = page.getByRole("button", { name: /^region\b/i });
    const clear = page.getByRole("button", { name: "Clear all filters" });
    await expect(async () => {
      await search.fill("");
      await search.fill("Sam");
      await expect(clear).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await clear.click();
    await expect(search).toBeEmpty();
    await expect(clear).toBeHidden();
    const controls = [search, focus, region];
    const before = await Promise.all(
      controls.map((control) => control.boundingBox()),
    );
    await search.fill("Sam");
    await expect(clear).toBeVisible();
    for (const [index, control] of controls.entries()) {
      expect(await control.boundingBox()).toEqual(before[index]);
    }
    await clear.click();
    await expect(search).toBeEmpty();
    await expect(clear).toBeHidden();
  });
}
