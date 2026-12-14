import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const expectedHomePath = process.env.E2E_EXPECTED_HOME_PATH;

const expectedPostSignOutPath =
  process.env.E2E_EXPECTED_SIGNOUT_PATH || "/login";

function requireSessionGuardConfig() {
  test.skip(
    !email || !password || !expectedHomePath,
    "Set E2E_EMAIL, E2E_PASSWORD, and E2E_EXPECTED_HOME_PATH.",
  );

  if (!email || !password || !expectedHomePath) {
    throw new Error("Missing session guard environment variables");
  }

  return { email, password, expectedHomePath };
}

async function openSignOutMenu(page: Page) {
  const profileMenu = page.getByRole("button", { name: "Open profile menu" });
  const accountMenu = page.getByTestId("account-menu").first();

  if (await profileMenu.isVisible().catch(() => false)) {
    await profileMenu.click();

    return;
  }

  if (await accountMenu.isVisible().catch(() => false)) {
    await accountMenu.click();
  }
}

test("session guard flow: login, persistence, /login redirect, sign out", async ({
  page,
}) => {
  const config = requireSessionGuardConfig();

  await page.goto("/login");
  await page.locator("#email").fill(config.email);
  await page.locator("#password").fill(config.password);
  await page.getByRole("button", { name: "Sign In" }).click();

  await page.waitForURL((url) => !url.pathname.startsWith("/login"), {
    timeout: 20_000,
  });
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(config.expectedHomePath);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(config.expectedHomePath);

  await page.goto("/login");
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(config.expectedHomePath);

  await openSignOutMenu(page);

  const signOutButton = page.getByTestId("auth-signout").first();
  await expect(signOutButton).toBeVisible({ timeout: 10_000 });
  await signOutButton.click();

  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(expectedPostSignOutPath);
});
