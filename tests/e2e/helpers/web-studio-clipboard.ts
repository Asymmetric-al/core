import { expect as baseExpect } from "@playwright/test";
import type { Page } from "@playwright/test";

const expect = baseExpect.configure({ timeout: 90_000 });

export const CLIPBOARD = "_payloadClipboard";

export async function clipboardOf(page: Page) {
  await page.waitForLoadState("load");

  return await page
    .evaluate((key) => localStorage.getItem(key), CLIPBOARD)
    .catch(() => undefined);
}

export async function openLayoutClipboard(page: Page) {
  const layout = page.locator(".field-type.blocks-field").first();
  await expect(layout).toBeVisible();
  await layout.getByRole("button", { name: "More options" }).first().click();
  await expect(
    page.getByRole("menuitem", { name: "Copy Field" }),
  ).toBeVisible();
}
