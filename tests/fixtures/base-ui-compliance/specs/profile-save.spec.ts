import { test, expect } from "./test";

import type { Locator, Page } from "@playwright/test";

async function focusedName(page: Page) {
  return await page.evaluate(() => {
    const active = document.activeElement;

    if (!active) {
      return "";
    }

    const labelledBy = active.ariaLabelledByElements?.[0];

    return `${active.tagName} ${(labelledBy ?? active).textContent?.trim()}`;
  });
}

async function walk(page: Page, key: "Tab" | "Shift+Tab", count: number) {
  const stops: string[] = [];

  for (let step = 0; step < count; step += 1) {
    await page.keyboard.press(key);
    stops.push(await focusedName(page));
  }

  return stops;
}

async function expectNoWrapperStop(region: Locator) {
  const saves = region.getByRole("button", { name: /Save changes|Saving/ });

  for (const save of await saves.all()) {
    await expect(
      region.locator('div[tabindex="0"]').filter({ has: save }),
    ).toHaveCount(0);
  }

  await expect(region.locator('div[tabindex="0"]')).toHaveCount(0);
}

test("giving page Save adds one native stop per enabled copy and submits once from the keyboard", async ({
  page,
}) => {
  const region = page.getByRole("region", {
    name: "Giving page save contracts",
  });

  const before = region.getByRole("button", { name: "Before giving page" });
  const name = region.getByRole("textbox", { name: "Public display name" });
  const submits = region.getByRole("status", { name: "Giving page submits" });

  await expectNoWrapperStop(region);
  await before.focus();
  await expect.poll(() => walk(page, "Tab", 1)).toEqual(["INPUT "]);
  await expect(name).toBeFocused();

  await name.fill("Sam Ortiz, Nairobi");
  await expectNoWrapperStop(region);
  await before.focus();
  expect(await walk(page, "Tab", 6)).toEqual([
    "BUTTON Discard",
    "BUTTON Save changes",
    "INPUT ",
    "BUTTON Discard",
    "BUTTON Save changes",
    "BUTTON Finish giving page save",
  ]);
  expect(await walk(page, "Shift+Tab", 5)).toEqual([
    "BUTTON Save changes",
    "BUTTON Discard",
    "INPUT ",
    "BUTTON Save changes",
    "BUTTON Discard",
  ]);

  await page.keyboard.press("Tab");
  await expect(
    region.getByRole("button", { name: "Save changes" }).first(),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(submits).toHaveText("1");
  await expect(
    region.getByRole("button", { name: "Saving…" }).first(),
  ).toBeDisabled();
  await expect(region.locator("form")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(submits).toHaveText("1");
  await expectNoWrapperStop(region);

  await region.getByRole("button", { name: "Finish giving page save" }).click();
  await name.fill("Sam Ortiz, Kisumu");
  await region.getByRole("button", { name: "Save changes" }).last().focus();
  await page.keyboard.press("Space");
  await expect(submits).toHaveText("2");
});
