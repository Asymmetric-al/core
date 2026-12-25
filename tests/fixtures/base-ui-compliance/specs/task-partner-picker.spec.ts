import { expect, test } from "./test";

import type { Page } from "@playwright/test";

const partners = {
  donors: [
    {
      id: "partner-fixture",
      name: "Jordan Lee",
      email: "jordan@example.test",
      avatar_url: null,
    },
  ],
  hasMore: false,
};

async function signIn(page: Page) {
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent("fixture-task-delete-control", {
        detail: { command: "signed-in", signedIn: true },
      }),
    ),
  );
}

async function openPicker(page: Page) {
  await page.goto("/task-toolbar.html");
  await page.getByRole("button", { name: "Add task", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Create Task", exact: true });

  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Partner" }).click();

  return { dialog, popup: page.locator('[data-slot="combobox-content"]') };
}

test("UI-110: the partner picker says it couldn't load partners until a profile arrives, then lists them with no stale failure", async ({
  page,
}) => {
  const reads: string[] = [];

  await page.route("**/api/missionary/donors?**", async (route) => {
    reads.push(route.request().url());
    await route.fulfill({ json: partners });
  });

  const { dialog, popup } = await openPicker(page);

  await expect(dialog).toContainText("Your tasks are unavailable");
  await expect(popup).toContainText("Couldn’t load your partners.");
  await expect(popup).not.toContainText("Loading partners");
  await expect(popup).not.toContainText("No partners found.");
  await expect(dialog.getByText("Couldn’t load your partners.")).toHaveCount(0);
  expect(reads).toHaveLength(0);

  await signIn(page);

  await expect(popup.getByRole("option", { name: /Jordan Lee/ })).toBeVisible();
  await expect(popup).not.toContainText("Couldn’t load your partners.");
  expect(reads).toHaveLength(1);
});

test("UI-110: a partners read refused with 401 says so in the open picker and recovers with Try again", async ({
  page,
  runtimeErrors,
}) => {
  let refuse = true;

  await page.route("**/api/missionary/donors?**", async (route) => {
    await (refuse
      ? route.fulfill({ status: 401, json: { error: "Unauthorized" } })
      : route.fulfill({ json: partners }));
  });

  const { dialog, popup } = await openPicker(page);

  await signIn(page);

  const retry = dialog.getByRole("button", { name: "Try again" });

  await expect(retry).toBeVisible();
  await expect(popup).toContainText("Couldn’t load your partners.");
  await expect(popup).not.toContainText("No partners found.");
  await expect
    .poll(() => [...runtimeErrors])
    .toEqual(
      expect.arrayContaining([
        expect.stringContaining("status of 401"),
        expect.stringMatching(
          /^Error fetching partners: TaskRouteRefusedError/,
        ),
      ]),
    );
  expect(runtimeErrors).toHaveLength(2);
  runtimeErrors.length = 0;

  refuse = false;
  await page.keyboard.press("Escape");
  await retry.click();

  await expect(retry).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "Partner" }).click();
  await expect(popup.getByRole("option", { name: /Jordan Lee/ })).toBeVisible();
});
