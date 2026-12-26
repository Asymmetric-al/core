import { AxeBuilder } from "@axe-core/playwright";

import { expect, test } from "./test";

import type { Page } from "@playwright/test";

function deletionState(page: Page) {
  return page.getByRole("status", {
    name: "Task deletion fixture state",
    includeHidden: true,
  });
}

for (const viewport of [
  { width: 320, height: 820 },
  { width: 1440, height: 1000 },
]) {
  test(`same-titled task confirmations name their partner and delete only that task at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto("/task-toolbar.html?duplicates=1");
    await page
      .getByRole("button", { name: "List view", exact: true })
      .press("Enter");
    await expect(
      page.getByRole("button", { name: "Move Thank-you call", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Select tasks", exact: true }),
    ).toBeVisible();

    const actions = page.getByRole("button", {
      name: "Actions for Thank-you call",
      exact: true,
    });

    await expect(actions).toHaveCount(2);
    await actions.nth(1).tap();
    await page
      .getByRole("menuitem", { name: "Delete task", exact: true })
      .tap();

    const dialog = page.getByRole("alertdialog", {
      name: "Delete task",
      exact: true,
    });

    await expect(dialog).toHaveAccessibleDescription(
      "“Thank-you call” for Ben Ito will be permanently deleted from Tasks and from the partner’s record. This can’t be undone.",
    );
    await expect(dialog).not.toContainText("Anna Reyes");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

    const axe = await new AxeBuilder({ page })
      .include('[role="alertdialog"]')
      .analyze();

    expect(axe.violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("task-delete-identity.png"),
      fullPage: true,
    });

    await dialog
      .getByRole("button", { name: "Delete task", exact: true })
      .tap();
    await expect(dialog).toHaveCount(0);
    await expect(deletionState(page)).toContainText("task-thank-anna");
    await expect(deletionState(page)).not.toContainText("task-thank-ben");
  });

  test(`partner task confirmation states the permanent consequence at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto("/task-toolbar.html?surface=donor&duplicates=1");

    await page
      .getByRole("button", { name: "Actions for Thank-you call", exact: true })
      .first()
      .tap();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).tap();

    const dialog = page.getByRole("alertdialog", {
      name: "Delete Thank-you call?",
      exact: true,
    });

    await expect(dialog).toHaveAccessibleDescription(
      "This task will be permanently deleted from this partner’s record and from Tasks. This can’t be undone.",
    );
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath("donor-task-delete-consequence.png"),
      fullPage: true,
    });
    await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(deletionState(page)).toContainText("task-thank-anna");
    await expect(deletionState(page)).toContainText("task-thank-ben");
  });
}
