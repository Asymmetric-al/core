import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { FIXTURE, gate, panel } from "./helpers";

async function position(locator: Locator) {
  const bounds = await locator.boundingBox();

  if (!bounds) {
    throw new Error(`No visible bounds for ${locator.toString()}`);
  }

  return { x: bounds.x, y: bounds.y, width: bounds.width };
}

test.beforeEach(async ({ request }) => {
  await request.post(`${FIXTURE}/fixture/reset`);
});

for (const view of [
  {
    tab: "runs",
    anchors: (scope: Locator) => [scope.getByRole("heading", { name: "Runs" })],
    content: (scope: Locator) =>
      scope.getByRole("searchbox", { name: "Search runs" }),
  },
  {
    tab: "health",
    anchors: (scope: Locator) => [
      scope.getByRole("heading", { name: "Admission capacity" }),
      scope.getByRole("region", {
        name: "Delivery runs on the current engine page",
      }),
      scope.getByRole("heading", { name: "Attention" }),
      scope.getByRole("heading", { name: "Analysis", exact: true }),
    ],
    content: (scope: Locator) =>
      scope.getByRole("button", { name: "Open report" }).first(),
  },
]) {
  test(`${view.tab} keeps visible sections in place during the first observation`, async ({
    page,
  }, testInfo) => {
    const response = gate();
    await page.route(
      "**/api/console/snapshot?**",
      async (route) => {
        await response.promise;
        await route.continue();
      },
      { times: 1 },
    );

    try {
      await page.goto(`/#${view.tab}`);
      const current = panel(page);
      const anchors = view.anchors(current);

      for (const anchor of anchors) {
        await expect(anchor).toBeVisible();
      }

      await expect(page.getByText("Connecting", { exact: true })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const before = await Promise.all(anchors.map(position));

      response.resolve();
      await expect(view.content(current)).toBeVisible();
      const after = await Promise.all(anchors.map(position));
      await testInfo.attach("first-observation-positions", {
        body: JSON.stringify({ before, after }, null, 2),
        contentType: "application/json",
      });
      expect(after).toEqual(before);
    } finally {
      response.resolve();
    }
  });
}

test("active agent columns stay put while elapsed times update", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/#runs");

  const activeAgents = panel(page).getByRole("table", {
    name: "Nodes the engine reports running, with role, model and timing",
  });

  const duration = activeAgents.getByText(/so far$/).first();
  await expect(duration).toBeVisible();
  await page.getByRole("button", { name: "Pause live updates" }).click();
  await page.evaluate(() => document.fonts.ready);
  const headers = await activeAgents.getByRole("columnheader").all();
  const before = await Promise.all(headers.map(position));
  const time = await duration.textContent();

  await page.clock.fastForward(1000 * 60 * 60 * 24 * 14);

  await expect(duration).not.toHaveText(time ?? "");
  expect(await Promise.all(headers.map(position))).toEqual(before);
});
