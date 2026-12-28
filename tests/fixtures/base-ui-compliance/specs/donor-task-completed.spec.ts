import { AxeBuilder } from "@axe-core/playwright";

import { expect, test } from "./test";

test.use({
  fixture: {
    path: "/task-toolbar.html?surface=donor&paged=1",
    heading: "Tasks",
  },
});

test("keyboard paging puts focus on the first visible new completion, including the final page", async ({
  page,
}, testInfo) => {
  const more = page.getByRole("button", { name: "Load more tasks: Completed" });
  const done = page.getByRole("checkbox", { checked: true });

  const active = page.getByRole("checkbox", {
    name: "Mark Call partner complete",
  });

  await expect(active).not.toBeChecked();
  await expect(done).toHaveCount(5);
  await expect(page.getByText("Completed (56)")).toBeVisible();
  await page
    .getByRole("button", { name: "Delete Visit 5", exact: true })
    .focus();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include("#task-toolbar-contracts")
    .analyze();

  expect(axe.violations).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("checkbox", { name: "Mark Visit 6 complete" }),
  ).toBeFocused();
  await expect(done).toHaveCount(55);
  await more.press("Space");

  const last = page.getByRole("checkbox", { name: "Mark Visit 56 complete" });

  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  expect(
    await last.evaluate((node) => node.checkVisibility({ checkOpacity: true })),
  ).toBe(true);
  await expect(done).toHaveCount(56);
  await expect(more).toHaveCount(0);
  await expect(active).not.toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("completed-page.png") });
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Delete Visit 56" }),
  ).toBeFocused();
});
