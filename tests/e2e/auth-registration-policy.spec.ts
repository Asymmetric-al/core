import { expect, test } from "@playwright/test";

test("registration policy UI", async ({ page }) => {
  const registrationEnabled = process.env.E2E_REGISTRATION_ENABLED
    ? process.env.E2E_REGISTRATION_ENABLED === "true"
    : true;

  await page.goto("/register");

  if (registrationEnabled) {
    await expect(page.getByLabel("First Name")).toHaveCount(0);
    await expect(page.getByLabel("Last Name")).toHaveCount(0);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Create Account" }),
    ).toBeVisible();

    // Public registration must not expose privileged role selection.
    await expect(page.getByText("I am a...")).toHaveCount(0);
    await expect(page.getByText("Administrator")).toHaveCount(0);
    await expect(page.getByText("Staff")).toHaveCount(0);

    return;
  }

  await expect(
    page.getByText(
      "Self-service registration is not available for this portal.",
    ),
  ).toBeVisible();
});
