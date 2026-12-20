import { expect, test } from "@playwright/test";

const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const expectedPostLoginPath = process.env.E2E_EXPECTED_POST_LOGIN_PATH;
const protectedPath = process.env.E2E_PROTECTED_PATH;
const expectedProtectedPath = process.env.E2E_EXPECTED_PROTECTED_PATH;

function requirePermissionsConfig() {
  test.skip(
    !email ||
      !password ||
      !expectedPostLoginPath ||
      !protectedPath ||
      !expectedProtectedPath,
    "Set E2E_EMAIL, E2E_PASSWORD, E2E_EXPECTED_POST_LOGIN_PATH, E2E_PROTECTED_PATH, E2E_EXPECTED_PROTECTED_PATH.",
  );

  if (
    !email ||
    !password ||
    !expectedPostLoginPath ||
    !protectedPath ||
    !expectedProtectedPath
  ) {
    throw new Error("Missing permissions guard environment variables");
  }

  return {
    email,
    password,
    expectedPostLoginPath,
    protectedPath,
    expectedProtectedPath,
  };
}

test("permissions guard flow", async ({ page }) => {
  const config = requirePermissionsConfig();

  await page.goto("/login");
  await page.locator("#email").fill(config.email);
  await page.locator("#password").fill(config.password);
  await page.getByRole("button", { name: "Sign In" }).click();

  await page.waitForURL((url) => !url.pathname.startsWith("/login"), {
    timeout: 20_000,
  });
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(config.expectedPostLoginPath);

  await page.goto(config.protectedPath, { waitUntil: "domcontentloaded" });
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 20_000 })
    .toBe(config.expectedProtectedPath);
});
