import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

export async function expectTouchTarget(control: Locator) {
  await expect(control).toBeVisible();

  const box = await control.evaluate((node) => {
    const { width, height } = node.getBoundingClientRect();

    return { width, height };
  });

  expect
    .soft(box.width, `Width of ${control.toString()}`)
    .toBeGreaterThanOrEqual(44);
  expect
    .soft(box.height, `Height of ${control.toString()}`)
    .toBeGreaterThanOrEqual(44);
}
