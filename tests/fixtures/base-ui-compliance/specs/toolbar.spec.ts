import { AxeBuilder } from "@axe-core/playwright";

import { test, expect } from "./test";

test("responsive toolbar keeps column and export names when visible text is hidden", async ({
  page,
}) => {
  const scope = page.locator("#toolbar-contracts");
  await page.setViewportSize({ width: 390, height: 844 });

  const columns = scope.getByRole("button", {
    name: "Toggle columns",
    exact: true,
  });

  await expect(columns).toBeVisible();
  await columns.focus();
  await columns.press("Enter");
  const email = page.getByRole("menuitemcheckbox", { name: "Email" });
  await expect(email).toBeVisible();
  await email.click();
  await page.keyboard.press("Escape");
  await expect(
    scope.getByRole("status", { name: "Visible columns" }),
  ).toHaveText("name");
  await expect(columns).toBeFocused();
  const searchTrigger = scope.getByRole("button", { name: "Open search" });
  await expect(searchTrigger).toHaveAttribute("aria-expanded", "false");
  await searchTrigger.click();
  await expect(
    scope.getByRole("button", { name: "Close search" }),
  ).toHaveAttribute("aria-expanded", "true");
  const search = scope.getByRole("textbox", { name: "Search people" });
  await expect(search).toBeFocused();
  await search.fill("Ada");
  await scope.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await page.setViewportSize({ width: 700, height: 844 });

  const exportButton = scope.getByRole("button", {
    name: "Export table",
    exact: true,
  });

  await expect(exportButton).toBeVisible();
  await expect(exportButton.getByText("Export", { exact: true })).toBeHidden();
  await exportButton.click();
  await expect(scope.getByRole("status", { name: "Table exports" })).toHaveText(
    "1",
  );

  const axe = await new AxeBuilder({ page })
    .include("#toolbar-contracts")
    .analyze();

  expect(axe.violations).toEqual([]);
});

test("mobile filters apply before dismissal and stay selected on Escape and Close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scope = page.locator("#toolbar-contracts");
  const trigger = scope.getByRole("button", { name: /^Filters/ });
  const selection = scope.getByLabel("Active people filter");
  await trigger.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Filters", exact: true });
  await expect(drawer).toHaveAccessibleDescription(
    "Filters apply automatically.",
  );
  const people = drawer.getByRole("combobox", { name: "People", exact: true });
  await people.press("Enter");

  const search = page.getByRole("combobox", {
    name: "Search people",
    exact: true,
  });

  await expect(search).toBeFocused();
  await search.fill("Ada");
  const ada = page.getByRole("option", { name: /^Ada/ });
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(ada).toHaveAttribute("aria-selected", "true");
  await search.press("Escape");
  await expect(people).toBeFocused();
  await expect(selection).toHaveText('["Ada"]');

  const close = drawer.getByRole("button", { name: "Close", exact: true });
  await page.keyboard.press("Tab");
  await expect(
    drawer.getByRole("button", { name: "Reset filters" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport();
  await expect(drawer.getByRole("button", { name: "Apply" })).toHaveCount(0);

  const axe = await new AxeBuilder({ page })
    .include('[data-slot="drawer-content"]')
    .analyze();

  expect(axe.violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(selection).toHaveText('["Ada"]');

  await trigger.tap();
  await close.tap();
  await expect(drawer).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(selection).toHaveText('["Ada"]');
});
