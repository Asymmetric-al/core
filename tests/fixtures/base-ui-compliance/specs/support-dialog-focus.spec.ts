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

async function tabTo(page: Page, target: Locator) {
  const maxStops = 16;

  for (let stop = 0; stop < maxStops; stop += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(
    target,
    `Tab did not reach the control within ${maxStops} stops`,
  ).toBeFocused({ timeout: 0 });
}

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(
    !testInfo.project.name.startsWith("desktop-"),
    "Focus return is width-independent; the desktop projects cover both motion settings.",
  );
});

test.describe("Support Hub label settings dialog", () => {
  test.beforeEach(async ({ page }) => {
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
    await tabTo(page, dialog.getByRole("button", { name: "Cancel" }));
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

test.describe("Support Hub saved view dialog", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/support.html?layout=saved-views-bar");
  });

  test("Save filter returns focus to its opener after Escape and Cancel", async ({
    page,
  }) => {
    const opener = page.getByRole("button", { name: "Save filter" });
    const dialog = page.getByRole("dialog", { name: "Save current filter" });
    const name = dialog.getByRole("textbox", { name: "Name" });

    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expectFocusSettledOn(page, opener);

    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await tabTo(page, dialog.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Enter");
    await expectFocusSettledOn(page, opener);
  });

  test("Rename returns focus to the saved view's actions button", async ({
    page,
  }) => {
    const opener = page.getByRole("button", {
      name: "Saved view actions for Priority escalations",
    });

    await opener.focus();
    await page.keyboard.press("Enter");

    const rename = page.getByRole("menuitem", {
      name: "Rename or change scope",
    });

    await expect(rename).toBeFocused();
    await page.keyboard.press("Enter");

    const name = page
      .getByRole("dialog", { name: "Edit saved view" })
      .getByRole("textbox", { name: "Name" });

    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Priority escalations");
    await page.keyboard.press("Escape");
    await expectFocusSettledOn(page, opener);
  });
});
