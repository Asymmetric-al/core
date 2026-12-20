// Checks & reviews, History & decisions, Performance and durable issue timers
// against the TEST-ONLY loopback fixtures.
import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import {
  FIXTURE,
  gate,
  noHorizontalOverflow,
  noSeriousAxe,
  panel,
  ready,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  await request.post(`${FIXTURE}/fixture/reset`);
});

async function wallMinutes(sheet: Locator) {
  const text = await sheet
    .getByText(/since admission/)
    .first()
    .evaluate((node) => node.parentElement?.textContent ?? "");

  const match = /(\d+)h (\d+)m/.exec(text);

  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

test("every view says the data is a synthetic fixture", async ({ page }) => {
  await ready(page);
  const note = page.getByRole("region", { name: "Synthetic data" });
  await expect(note).toBeVisible();
  await expect(note).toContainText("Nothing on this page is live factory data");
});

test("checks and reviews separate internal, external, local and GitHub evidence and search on the server", async ({
  page,
}) => {
  await ready(page, "/#checks");
  const view = panel(page);
  await expect(
    view.getByRole("heading", { name: "Checks & reviews" }),
  ).toBeVisible();
  const list = view.getByRole("list", { name: "Checks and reviews" });
  await expect(list.getByText("Micaiah", { exact: true })).toBeVisible();
  await expect(
    list.getByText("Hooked pre-push (ci:preflight)", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    list.getByText("Review thread thread-1", { exact: true }),
  ).toBeVisible();
  await expect(
    view.getByText("Not recorded by the factory", { exact: true }),
  ).toBeVisible();
  await view
    .getByRole("searchbox", { name: "Search checks and reviews" })
    .fill("#104");
  await view.getByRole("button", { name: "Search", exact: true }).click();
  await expect(
    view.getByText("1 matching record.", { exact: true }),
  ).toBeVisible();
  await expect(list.getByText("Round 1", { exact: true })).toBeVisible();
  await noHorizontalOverflow(page);
  await noSeriousAxe(page);
  await list.getByRole("button", { name: "#104", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "Issue #104" }),
  ).toBeVisible();
});

test("history and decisions are searchable, filterable and paged", async ({
  page,
}) => {
  await ready(page, "/#history");
  const view = panel(page);
  const list = view.getByRole("list", { name: "History records" });
  await expect(list.getByText("Samson selected #102")).toBeVisible();
  await expect(list.getByText("Hold #107")).toBeVisible();
  await expect(
    list.getByText("Reviews repeatedly find missing labels"),
  ).toBeVisible();
  await view.getByRole("searchbox", { name: "Search history" }).fill("roadmap");
  await view.getByRole("button", { name: "Search", exact: true }).click();
  await expect(
    view.getByText("2 matching records.", { exact: true }),
  ).toBeVisible();
  await view.getByRole("searchbox", { name: "Search history" }).fill("");
  await expect(
    view.getByText("2 matching records.", { exact: true }),
  ).toBeHidden();
  await expect(
    view.getByRole("navigation", { name: "History pages" }),
  ).toBeVisible();
  await noHorizontalOverflow(page);
  await noSeriousAxe(page);
});

test("history categories keep their position while a filtered page arrives", async ({
  page,
}) => {
  const release = gate();
  await page.route(
    (url) =>
      url.pathname === "/api/console/ledger" &&
      url.searchParams.get("q") === "roadmap",
    async (route) => {
      await release.promise;
      await route.continue();
    },
  );

  try {
    await ready(page, "/#history");
    const view = panel(page);

    const categories = view.getByRole("list", {
      name: "Recorded history by kind",
    });

    const categoryTop = () =>
      categories.evaluate(
        (element) => element.getBoundingClientRect().top + window.scrollY,
      );

    await expect(categories).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const initialTop = await categoryTop();

    await view
      .getByRole("searchbox", { name: "Search history" })
      .fill("roadmap");
    await view.getByRole("button", { name: "Search", exact: true }).click();
    await expect(view.getByText("· reading…", { exact: true })).toBeVisible();
    expect(await categoryTop()).toBeCloseTo(initialTop);

    release.resolve();
    await expect(view.getByRole("status")).toHaveText("2 matching records.");
    expect(await categoryTop()).toBeCloseTo(initialTop);
  } finally {
    release.resolve();
  }
});

test("history paging controls stay in place during and after the next read", async ({
  page,
  request,
}) => {
  expect(
    (
      await request.post(`${FIXTURE}/fixture/scale`, {
        data: { issues: 60, history: 6 },
      })
    ).ok(),
  ).toBeTruthy();
  await ready(page, "/#history");
  const nav = page.getByRole("navigation", { name: "History pages" });
  const older = nav.getByRole("button", { name: "Older" });
  const newer = nav.getByRole("button", { name: "Newer" });

  const positions = () =>
    Promise.all(
      [older, newer].map((button) =>
        button.evaluate((element) => {
          const rect = element.getBoundingClientRect();

          return [
            rect.left + window.scrollX,
            rect.top + window.scrollY,
            rect.width,
            rect.height,
          ];
        }),
      ),
    );

  const nextPage = gate();
  await page.route(
    (url) =>
      url.pathname.endsWith("/api/console/ledger") &&
      Number(url.searchParams.get("offset")) > 0,
    async (route) => {
      await nextPage.promise;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await expect(older).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    const before = await positions();
    await older.click();
    await expect(nav.getByText(/reading…/)).toBeVisible();
    expect(await positions()).toEqual(before);
    nextPage.resolve();
    await expect(newer).toBeEnabled();
    expect(await positions()).toEqual(before);
  } finally {
    nextPage.resolve();
  }
});

test("performance counts verified deliveries and says when history is insufficient", async ({
  page,
}) => {
  await ready(page, "/#performance");
  const view = panel(page);
  await expect(
    view.getByRole("heading", { name: "Verified deliveries" }),
  ).toBeVisible();
  await expect(
    view.getByText(
      "Not enough history: 1 of 5 comparable verified deliveries",
      {
        exact: false,
      },
    ),
  ).toBeVisible();
  await expect(
    view.getByText("Rounds do not record when they started", { exact: false }),
  ).toBeVisible();
  await expect(
    view.getByText("No final acceptance is recorded").first(),
  ).toBeVisible();
  await expect(
    view.getByText("never ranked by lines changed, tokens", { exact: false }),
  ).toBeVisible();
  await noHorizontalOverflow(page);
  await noSeriousAxe(page);
});

test("a paused performance read says when it is stale and refreshes on request", async ({
  page,
}) => {
  await page.clock.install();
  await ready(page, "/#performance");
  const view = panel(page);
  await expect(
    view.getByRole("heading", { name: "Verified deliveries" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Pause live updates", exact: true })
    .click();
  await page.clock.fastForward(125_000);
  const stale = view.getByText("This observation is stale", { exact: false });
  await expect(stale).toBeVisible();
  await view.getByRole("button", { name: "Refresh performance" }).click();
  await expect(stale).toHaveCount(0);
});

test("an issue's elapsed time comes from durable records and survives a reload", async ({
  page,
}) => {
  await ready(page);
  await page
    .getByRole("button", { name: "Issue #101", exact: true })
    .first()
    .click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("heading", { name: "Elapsed time" }),
  ).toBeVisible();
  await expect(sheet.getByText("Issue wall time")).toBeVisible();
  await expect(
    sheet.getByText("running", { exact: true }).first(),
  ).toBeVisible();
  const role = sheet.getByRole("row", { name: /Bezalel/ });
  await expect(role).toBeVisible();

  const before = await wallMinutes(sheet);
  expect(before).toBeGreaterThanOrEqual(120);
  await page.reload();
  await page
    .getByRole("button", { name: "Issue #101", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("dialog").getByText("Issue wall time"),
  ).toBeVisible();
  expect(await wallMinutes(sheet)).toBeGreaterThanOrEqual(before);
  await noSeriousAxe(page);
});
