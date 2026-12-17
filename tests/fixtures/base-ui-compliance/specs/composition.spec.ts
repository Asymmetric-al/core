import assert from "node:assert/strict";

import { AxeBuilder } from "@axe-core/playwright";

import { test, expect } from "./test";

import type { Locator, Page } from "@playwright/test";

async function expectTooltipVisibilityForViewport(
  page: Page,
  tooltip: Locator,
) {
  await ((page.viewportSize()?.width ?? 1280) < 768
    ? expect(tooltip).toBeHidden()
    : expect(tooltip).toBeVisible());
}

test("CRM view actions stay inside a 320px dialog", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page
    .getByRole("button", { name: "Open tenant default confirmation" })
    .click();

  const dialog = page.getByRole("dialog", {
    name: "Set organization default",
    exact: true,
  });

  await expect(dialog).toBeVisible();
  const dialogBounds = await dialog.boundingBox();
  expect(dialogBounds).not.toBeNull();
  assert.ok(dialogBounds);

  for (const name of ["Cancel", "Set organization default"]) {
    const action = dialog.getByRole("button", { name, exact: true });
    await expect(action).toBeVisible();
    const actionBounds = await action.boundingBox();
    expect(actionBounds).not.toBeNull();
    assert.ok(actionBounds);
    expect(actionBounds.x).toBeGreaterThanOrEqual(dialogBounds.x);
    expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(
      dialogBounds.x + dialogBounds.width,
    );
  }

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("CRM view names retain distinct unbroken suffixes", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole("button", { name: "Gift history views" }).click();

  for (const suffix of ["First", "Second"]) {
    const option = page.getByRole("menuitemradio", {
      name: `${"SharedPrefix".repeat(20)}${suffix}`,
      exact: true,
    });

    await expect(option).toBeVisible();
    expect(
      await option
        .locator(".max-w-40")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
  }

  const rename = page.getByRole("menuitem", {
    name: `Rename “${"SharedPrefix".repeat(20)}First”…`,
    exact: true,
  });

  await expect(rename).toBeVisible();
  // The long name wraps inside the item instead of overflowing the menu.
  expect(
    await rename.locator("span").evaluate((element) => {
      const menuItem = element.closest('[role="menuitem"]');

      if (!menuItem) {
        throw new Error("Missing menu item");
      }

      const item = menuItem.getBoundingClientRect();

      const text = element.getBoundingClientRect();

      return (
        element.scrollWidth <= element.clientWidth &&
        text.left >= item.left &&
        text.right <= item.right
      );
    }),
  ).toBe(true);
});

test("pending authentication action stays focused and blocks duplicate activation", async ({
  page,
}) => {
  const scope = page.locator("#composition-contracts");

  const auth = scope.getByRole("button", {
    name: /Sign in fixture|Signing in/,
  });

  await auth.click();
  await expect(auth).toBeFocused();
  await expect(auth).toHaveAccessibleName("Signing in");
  await expect(auth).toHaveAttribute("aria-disabled", "true");
  await expect(auth).not.toHaveAttribute("disabled");
  await expect(auth).toHaveCSS("opacity", "0.5");
  await page.keyboard.press("Space");
  await expect(
    scope.getByRole("status", { name: "Auth activations" }),
  ).toHaveText("1");
});

test("sidebar composition keeps render state, cancellation and native links", async ({
  page,
}) => {
  const scope = page.locator("#composition-contracts");
  const composed = scope.getByRole("button", { name: "Composed Projects" });
  await composed.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(composed).toHaveAttribute("data-render-size", "lg");
  const tooltip = page.getByText("Projects help", { exact: true });
  await expectTooltipVisibilityForViewport(page, tooltip);

  await page.keyboard.press("Escape");
  await scope.getByRole("button", { name: "Toggle Sidebar" }).click();
  await expect(
    scope.getByRole("status", { name: "Sidebar changes" }),
  ).toHaveText("0");
  const link = scope.getByRole("link", { name: "Styled destination" });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#composition-destination$/);
  await expect(link).not.toHaveAttribute("role", "button");
});

test("product choice groups support keyboard selection and preserve saved values", async ({
  page,
}, testInfo) => {
  const scope = page.locator("#composition-contracts");
  const board = scope.getByRole("button", { name: "Board", exact: true });
  const table = scope.getByRole("button", { name: "Table", exact: true });
  await board.focus();
  await page.keyboard.press("ArrowRight");
  await expect(table).toBeFocused();
  await page.keyboard.press("Space");
  await expect(scope.getByRole("status", { name: "Chosen layout" })).toHaveText(
    "table",
  );
  await page.keyboard.press("Space");
  await expect(table).toHaveAttribute("aria-pressed", "true");
  await scope
    .getByRole("button", { name: "Use Neutral tone", exact: true })
    .focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    scope.getByRole("button", { name: "Use Blue tone", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Space");
  await scope.getByLabel("Name", { exact: true }).fill("Finance");
  await scope.getByRole("button", { name: "Create label" }).click();
  await expect(
    scope.getByRole("status", { name: "Saved label" }),
  ).toContainText('"tone":"blue"');
  await expect(board).toHaveAccessibleName("Board");
  await expect(table).toHaveAccessibleName("Table");
  expect(
    await scope.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);

  const axe = await new AxeBuilder({ page })
    .include("#composition-contracts")
    .analyze();

  expect(axe.violations).toEqual([]);
  await scope.screenshot({
    path: testInfo.outputPath("composition-contracts.png"),
  });
});
