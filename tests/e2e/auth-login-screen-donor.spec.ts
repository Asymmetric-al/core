import { expect, test } from "@playwright/test";

test("donor login screen renders shared auth UI", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();

  const signInVisible = await page
    .getByRole("button", { name: "Sign In" })
    .isVisible()
    .catch(() => false);

  const demoVisible = await page
    .getByRole("button", { name: "Demo Access" })
    .isVisible()
    .catch(() => false);

  expect(signInVisible || demoVisible).toBe(true);
});

for (const viewport of [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`sign-in fields and submit stay in place when a refusal arrives at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);

    const refusal =
      "We couldn’t sign you in with that email and password. Check them and try again, or reset your password.";

    await page.route("**/api/auth/sign-in", (route) =>
      route.fulfill({ status: 401, json: { ok: false, error: refusal } }),
    );
    await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/auth/session",
        { timeout: 90_000 },
      ),
      page.goto("/login", { waitUntil: "domcontentloaded" }),
    ]);
    await page.evaluate(() => document.fonts.ready);
    const email = page.getByLabel("Email", { exact: true });
    const password = page.getByLabel("Password", { exact: true });
    const submit = page.getByRole("button", { name: /^sign in$/i });
    await email.fill("layout-audit@example.test");
    await password.fill("invalid-fixture-password");
    const controls = [email, password, submit];

    const before = await Promise.all(
      controls.map((control) => control.boundingBox()),
    );

    await submit.click();
    await expect(
      page.getByRole("alert").filter({ hasText: refusal }),
    ).toBeVisible();
    await expect(email).toHaveAccessibleDescription(refusal);

    for (const [index, control] of controls.entries()) {
      expect(await control.boundingBox()).toEqual(before[index]);
    }
  });
}
