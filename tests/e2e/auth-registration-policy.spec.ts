import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

function isRegistrationEnabled(): boolean {
  return process.env.E2E_REGISTRATION_ENABLED
    ? process.env.E2E_REGISTRATION_ENABLED === "true"
    : true;
}

async function expectRegistrationPolicyUI(
  page: Page,
  registrationEnabled: boolean,
): Promise<boolean> {
  if (registrationEnabled) {
    await expect(page.getByLabel("First Name")).toHaveCount(0);
    await expect(page.getByLabel("Last Name")).toHaveCount(0);
    await expect(
      page.getByText(/start from your organization’s website/),
    ).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await expect(page.getByLabel("Password")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Create Account" }),
    ).toHaveCount(0);

    // Public registration must not expose privileged role selection.
    await expect(page.getByText("I am a...")).toHaveCount(0);
    await expect(page.getByText("Administrator")).toHaveCount(0);
    await expect(page.getByText("Staff")).toHaveCount(0);

    return true;
  }

  await expect(
    page.getByText(
      "Self-service registration is not available for this portal.",
    ),
  ).toBeVisible();

  return true;
}

test("registration policy UI", async ({ page }) => {
  const registrationEnabled = isRegistrationEnabled();

  await page.goto("/register");
  expect(await expectRegistrationPolicyUI(page, registrationEnabled)).toBe(
    true,
  );
});
