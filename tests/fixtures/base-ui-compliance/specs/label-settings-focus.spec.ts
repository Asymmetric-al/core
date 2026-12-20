import { expect, test } from "@playwright/test";

import type { Locator, Page } from "@playwright/test";

async function expectFocusSettledOn(page: Page, target: Locator) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(target).toBeFocused();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
  await expect(target).toBeFocused();
}

test.describe("Support Hub label settings dialog", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(
      !testInfo.project.name.startsWith("desktop-"),
      "Focus return is width-independent; the desktop projects cover both motion settings.",
    );
    await page.goto("/support.html?layout=label-settings");
  });

  test("New label returns focus to its opener after Escape and Cancel", async ({
    page,
  }) => {
    const opener = page.getByRole("button", { name: "New label" });
    const dialog = page.getByRole("dialog", { name: "New label" });
    const name = dialog.getByRole("textbox", { name: "Name" });

    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expectFocusSettledOn(page, opener);

    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    const cancel = dialog.getByRole("button", { name: "Cancel" });

    while (
      !(await cancel.evaluate((node) => node === document.activeElement))
    ) {
      await page.keyboard.press("Tab");
    }

    await page.keyboard.press("Enter");
    await expectFocusSettledOn(page, opener);
  });

  test("Edit returns focus to the row's Edit button", async ({ page }) => {
    const opener = page.getByRole("button", {
      name: "Edit CustomerEscalationTierBeta",
    });

    await opener.focus();
    await page.keyboard.press("Enter");

    const name = page
      .getByRole("dialog", { name: /CustomerEscalationTierBeta/ })
      .getByRole("textbox", { name: "Name" });

    await expect(name).toBeFocused();
    await expect(name).toHaveValue("CustomerEscalationTierBeta");
    await page.keyboard.press("Escape");
    await expectFocusSettledOn(page, opener);
  });

  test("discarding unsaved changes returns focus to New label", async ({
    page,
  }) => {
    const opener = page.getByRole("button", { name: "New label" });

    const name = page
      .getByRole("dialog", { name: "New label" })
      .getByRole("textbox", { name: "Name" });

    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await page.keyboard.type("Draft");
    await page.keyboard.press("Escape");

    const confirmation = page.getByRole("alertdialog", {
      name: "Discard unsaved changes?",
    });

    await confirmation
      .getByRole("button", { name: "Keep editing" })
      .press("Enter");
    await expect(confirmation).toHaveCount(0);
    await expect(name).toHaveValue("Draft");

    await name.press("Escape");
    await confirmation
      .getByRole("button", { name: "Discard changes" })
      .press("Enter");
    await expectFocusSettledOn(page, opener);
  });
});
