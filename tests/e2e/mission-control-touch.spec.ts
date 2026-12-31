import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { adminBaseURL } from "./base-urls";
import { serveParkedRefundTotal } from "./fixtures/parked-refund-total";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { waitForOverlayOpen } from "./helpers/overlay";
import { demoTenantPath } from "./helpers/tenant-address";
import { expectTouchTarget } from "./helpers/touch";
import { buildPopulatedBodies } from "../../docs/qa/admin-workspaces-hillclimb/fixtures/crm-contrib-fixtures";
import { installModuleFixtures } from "../../docs/qa/admin-workspaces-hillclimb/fixtures/module-fixtures.mjs";

const fund = "Church planting and field development";

const followUps = [
  {
    key: "critical:receipt_failed",
    title: "Receipt",
    urgency: "critical",
    count: 2,
  },
  {
    key: "high:correction_review",
    title: "Correction review",
    urgency: "high",
    count: 2,
  },
  { key: "high:provider_failed", title: "Provider", urgency: "high", count: 1 },
  {
    key: "normal:receipt_review",
    title: "Receipt review",
    urgency: "normal",
    count: 1,
  },
];

test.use({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });

test.describe.configure({ timeout: 300_000 });

test.beforeEach(async ({ context, page }) => {
  await hideNextDevOverlay(context);

  const session = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  expect(session.ok).toBe(true);
  await installModuleFixtures(page);
  await page.route("**/api/admin/organization-funds/summary**", (route) =>
    route.fulfill({
      json: {
        funds: ["General ministry", fund, "Emergency relief"].map(
          (name, index) => ({
            id: `c1000000-0000-4000-8000-00000000000${index + 1}`,
            name,
            shortcutRank: index + 1,
            publicVisibility: "listed",
            restrictionClass: "purpose_restricted",
            netGivingCents: 239_770_608,
            currencies: ["USD"],
            giftCount: 2,
            donorCount: 2,
            awaitingReview: {
              giftCount: 0,
              amountCents: 0,
              currencies: ["USD"],
            },
          }),
        ),
        filters: { dateFrom: null, dateTo: null },
        completeness: {
          complete: true,
          includedGiftCount: 6,
          donationLimit: 1000,
        },
      },
    }),
  );
  await page.route("**/api/admin/workers/unreviewed-count", (route) =>
    route.fulfill({ json: { count: 0 } }),
  );
});

function controlBounds(target: Locator) {
  return target.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();

    return { x, y, width, height };
  });
}

async function home(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto(new URL(demoTenantPath("/"), adminBaseURL).href, {
    waitUntil: "domcontentloaded",
    timeout: 180_000,
  });
  await expect(
    page.getByRole("region", { name: "Organization funds", exact: true }),
  ).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => document.fonts.ready);
}

const top = (element: Locator) =>
  element.evaluate((node) => node.getBoundingClientRect().top);

for (const [tab, reviewState] of [
  ["Queue", "submitted"],
  ["All posts", "approved"],
] as const) {
  test(`moderation shows the first update in ${tab} on a phone`, async ({
    page,
  }) => {
    const post = {
      id: "clinic",
      title: "Clinic opens",
      content: "<p>We welcomed our first patients.</p>",
      author: { first_name: "Lee", last_name: "Park", avatar_url: null },
      status: "published",
      review_state: reviewState,
      worker_withheld: false,
      content_version: 1,
      post_type: "update",
      visibility: "public",
      created_at: "2026-11-10T12:00:00Z",
    };

    await page.route("**/api/admin/posts?*", (route) => {
      const { searchParams } = new URL(route.request().url());

      const posts =
        reviewState === "submitted" || !searchParams.has("reviewState")
          ? [post]
          : [];

      return route.fulfill({
        json: {
          posts,
          total: posts.length,
          stats: { total: 1, flagged: 0, hidden: 0 },
        },
      });
    });
    await page.route("**/api/admin/comments?*", (route) =>
      route.fulfill({ json: { comments: [], total: 0 } }),
    );
    await page.route("**/api/admin/publication-policies", (route) =>
      route.fulfill({ json: { policies: [] } }),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(new URL(demoTenantPath("/feed"), adminBaseURL).href, {
      waitUntil: "domcontentloaded",
      timeout: 180_000,
    });
    const first = page.getByRole("heading", { level: 3, name: post.title });
    await expect(first).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole("tab", { name: tab })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.evaluate(() => document.fonts.ready);
    await expect(first).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  });
}

test("a phone opens on the first gift and keeps the jump link in reach with a fund selected", async ({
  page,
}) => {
  const { endpoints } = buildPopulatedBodies();
  const response = endpoints["GET /api/admin/contributions"];
  const rows = response.rows.slice(0, 10);

  await page.route(
    (url) => url.pathname === "/api/admin/contributions",
    (route) =>
      route.fulfill({
        json: { ...response, rows, hasMore: false, nextCursor: null },
      }),
  );
  await page.route("**/api/admin/mission-control/needs-attention**", (route) =>
    route.fulfill({ json: { items: [], groups: [] } }),
  );
  await page.route("**/api/admin/organization-funds/gifts**", (route) =>
    route.fulfill({
      json: {
        fund: null,
        donationIds: rows.map((row) => row.id),
        giftCount: rows.length,
        netGivingCents: 12_345,
        currencies: ["USD"],
        completeness: {
          complete: true,
          includedGiftCount: rows.length,
          donationLimit: null,
        },
      },
    }),
  );
  const url = new URL(demoTenantPath("/contributions"), adminBaseURL);

  const firstGift = page
    .getByRole("list", { name: "Gifts" })
    .getByRole("listitem")
    .first()
    .getByRole("button");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url.href);
  await expect(firstGift).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("region", { name: "Summary" })).toBeInViewport();
  await expect.soft(firstGift).toBeInViewport({ ratio: 1 });
  const jump = page.getByRole("link", { name: "Jump to gifts" });
  await jump.tap();
  await expect(firstGift).toBeFocused();

  await page.setViewportSize({ width: 320, height: 640 });
  url.searchParams.set("funds", "organization");
  await page.goto(url.href);
  await expect(page.getByRole("region", { name: "Fund filter" })).toContainText(
    "$123.45",
  );
  await expect(jump).toBeInViewport({ ratio: 1 });
  await jump.tap();
  await expect(firstGift).toBeFocused();
  await expect(firstGift).toBeInViewport({ ratio: 1 });
});

test("the gift card keeps fund, amount and receipt in view at narrow widths", async ({
  page,
}) => {
  const { endpoints } = buildPopulatedBodies();
  const response = endpoints["GET /api/admin/contributions"];
  const givingName = "Emergency relief and community development";
  const large = 239_770_608;

  const rows = response.rows.slice(0, 10).map((row, i) =>
    i === 0
      ? {
          ...row,
          amount: large,
          amountGross: large,
          fundName: givingName,
          shared: {
            ...row.shared,
            amountCents: large,
            designationSummary: {
              ...row.shared.designationSummary,
              fundName: givingName,
            },
          },
        }
      : row,
  );

  await page.route(
    (url) => url.pathname === "/api/admin/contributions",
    (route) =>
      route.fulfill({
        json: { ...response, rows, hasMore: false, nextCursor: null },
      }),
  );
  await page.route("**/api/admin/mission-control/needs-attention**", (route) =>
    route.fulfill({ json: { items: [], groups: [] } }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(new URL(demoTenantPath("/contributions"), adminBaseURL).href);
  const grid = page.getByRole("region", { name: "Gifts", exact: true });
  const gifts = grid.getByRole("list", { name: "Gifts" });
  const card = gifts.getByRole("listitem").first();
  const name = card.getByText(givingName, { exact: true });
  await expect(name).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);

  const assertGiftLayout = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await expect(name).toBeVisible();
    const sum = card.getByText("$2,397,706.08", { exact: true });
    await expect(sum).toBeVisible();

    const selectable = card
      .locator("label")
      .filter({ has: page.getByRole("checkbox") });

    await expectTouchTarget(selectable);
    await expect
      .configure({ soft: true })
      .poll(
        () =>
          gifts.evaluate((list) => {
            const cards = [...list.querySelectorAll("li")];

            return cards.every((row) => {
              const bounds = row.getBoundingClientRect();

              const elements = [...row.querySelectorAll("span,button")].filter(
                (el) => el.clientWidth > 2,
              );

              return (
                bounds.width >= 250 &&
                elements.every(
                  (el) =>
                    el.scrollWidth <= el.clientWidth + 1 &&
                    el.getBoundingClientRect().right <= bounds.right + 1,
                )
              );
            });
          }),
        { timeout: 1200 },
      )
      .toBeTruthy();
    expect
      .soft(
        await name.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1,
        ),
      )
      .toBe(true);
  };

  await assertGiftLayout(320);
  await assertGiftLayout(390);
  await page.setViewportSize({ width: 768, height: 900 });
  await grid.getByRole("button", { name: "Card view", exact: true }).tap();

  for (const width of [768, 820, 1024, 1280, 1440]) {
    await assertGiftLayout(width);
  }

  await page.setViewportSize({ width: 320, height: 640 });
  const box = card.getByRole("checkbox");
  await card
    .locator("label")
    .filter({ has: page.getByRole("checkbox") })
    .tap();
  await expect(box).toBeChecked();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test.describe("Returned refund totals", () => {
  test.use({ locale: "en-US", timezoneId: "UTC" });

  test("on a phone a returned refund total needs a reason and a Stripe check covering all named refunds", async ({
    page,
  }) => {
    const { decisions, stopped } = await serveParkedRefundTotal(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      new URL(demoTenantPath("/contributions?parked=open"), adminBaseURL).href,
    );
    await expect(
      page.getByRole("button", {
        name: "Review parked payments",
        expanded: true,
      }),
    ).toBeVisible({ timeout: 60_000 });

    const row = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "Refunds in all: $40.27" }),
    });

    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText(
      "$40.27 failed or was canceled on March 5, 2026",
    );
    await expect(row).toContainText(
      "fits the refund of $40.27 on March 3, 2026 (failed or canceled)",
    );
    await expect(row).toContainText(
      "$25.13 on March 8, 2026 (paid back), which this total doesn't count",
    );
    await row.getByRole("button", { name: "Settle without a change" }).tap();

    const reason = row.getByRole("textbox", { name: "Decision reason" });

    const check = row.getByRole("checkbox", {
      name: /checked in Stripe.*no refund besides the ones named here/,
    });

    const save = row.getByRole("button", { name: "Save decision" });
    await expect(reason).toBeFocused();
    await check.tap();
    await expect(check).toBeChecked();
    await expect(save).toBeDisabled();
    await check.tap();
    await expect(check).not.toBeChecked();
    const note = "Only the two listed refunds appear in Stripe";
    await reason.fill(note);
    await expect(save).toBeDisabled();
    expect(decisions).toHaveLength(0);
    await check.press("Space");
    await expect(save).toBeEnabled();
    await save.tap();

    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Message settled. No gift was changed." }),
    ).toBeFocused();
    await expect(page.getByText("No parked payments.")).toBeVisible();
    expect(decisions).toEqual([
      {
        kind: "event",
        id: stopped.id,
        generation: 2,
        action: "abandon",
        confirmed: true,
        reason: note,
        message: { seen: stopped.message.seen, as: "refunds_fit" },
      },
    ]);
  });
});

test("the location table shows the full names of places sharing coordinates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1120, height: 800 });

  const place = "Harbor Community Development and Health Outreach Center";

  const locations = ["East", "West"].map((wing, index) => ({
    id: `5b0c3a52-4c1e-4c47-9a39-3f1f5e0b9d1${index}`,
    tenant_id: "00000000-0000-0000-0000-000000000001",
    title: `${place} – ${wing}`,
    lat: -1.3133,
    lng: 36.7876,
    type: "project",
    linked_id: null,
    summary: null,
    image_public_id: null,
    status: "published",
    sort_key: index,
    created_at: null,
    updated_at: null,
  }));

  await page.route("https://basemaps.cartocdn.com/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await page.route("**/api/admin/locations", (route) =>
    route.fulfill({
      json: { locations, linkedEntities: { missionaries: [], projects: [] } },
    }),
  );
  await page.goto(
    new URL(demoTenantPath("/mobilize/locations"), adminBaseURL).href,
  );
  await expect(
    page.getByRole("button", { name: "Place on map" }),
  ).toBeEnabled();
  await page.getByRole("tab", { name: "List", exact: true }).tap();
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  for (const { title } of locations) {
    const row = table.getByRole("row").filter({ hasText: title });
    await expect(row.getByText("-1.3133, 36.7876")).toBeVisible();
    const name = row.getByText(title, { exact: true });
    await expect(name).toBeVisible();
    expect(
      await name.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }

  const west = table.getByRole("button", {
    name: `${place} – West`,
    exact: true,
  });

  await west.press("Enter");
  const editor = page.getByRole("dialog", { name: "Edit location" });
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Cancel" }).tap();
  await expect(editor).toBeHidden();
  await expect(west).toBeFocused();
});

test("CRM notes and the location list show full titles on a phone", async ({
  page,
}) => {
  const { endpoints } = buildPopulatedBodies();
  await page.route(
    (url) => url.pathname === "/api/admin/crm/notes",
    (route) => route.fulfill({ json: endpoints["GET /api/admin/crm/notes"] }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(new URL(demoTenantPath("/crm/notes"), adminBaseURL).href);

  const note = page
    .getByText("Receipt bounce — personal email needed", { exact: true })
    .first();

  await expect(note).toBeVisible({ timeout: 60_000 });
  expect
    .soft(await note.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBeTruthy();
  await page.goto(
    new URL(demoTenantPath("/mobilize/locations"), adminBaseURL).href,
  );
  await page.getByRole("tab", { name: "List", exact: true }).tap();

  const location = page
    .getByText("Chiang Mai Learning Center", { exact: true })
    .first();

  await expect(location).toBeVisible({ timeout: 60_000 });
  expect
    .soft(await location.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBeTruthy();
  await location.tap();
  await expect(
    page.getByRole("dialog", { name: "Edit location" }),
  ).toBeVisible();
});

test("the commitments list shows the first card and loads its second page by touch", async ({
  page,
}) => {
  const { datasets, endpoints } = buildPopulatedBodies();
  const initial = endpoints["GET /api/admin/crm/relationships"];

  const commitments = datasets.crmRelationships.map((row) => ({
    ...row,
    recordKind: "commitment",
    domain: "pledges",
  }));

  await page.route(
    (url) => url.pathname === "/api/admin/crm/relationships",
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("after");

      if (cursor === null) {
        return route.fulfill({
          json: { ...initial, rows: commitments.slice(0, initial.rows.length) },
        });
      }

      expect(cursor).toBe(initial.nextCursor);

      return route.fulfill({
        json: {
          ...initial,
          rows: commitments.slice(initial.rows.length),
          hasMore: false,
          nextCursor: null,
        },
      });
    },
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(
    new URL(demoTenantPath("/crm/relationships?tab=commitments"), adminBaseURL)
      .href,
  );
  const more = page.getByRole("button", { name: "Load more", exact: true });
  await expect(more).toBeVisible({ timeout: 60_000 });

  const list = page.getByRole("list", {
    name: "Commitments",
    exact: true,
  });

  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(initial.rows.length);
  await page.evaluate(() => document.fonts.ready);
  await expect(cards.first()).toBeInViewport({ ratio: 1 });

  const toggle = page.getByRole("button", { name: "Commitment summary" });
  const summary = page.getByRole("region", { name: "Commitment summary" });
  await expect(summary).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(summary).toBeVisible();
  await expect(summary.getByText("Monthly commitments")).toBeVisible();
  await toggle.tap();
  await expect(summary).toBeHidden();
  await expect(cards.first()).toBeInViewport({ ratio: 1 });
  await more.tap();
  await expect(list.getByRole("listitem")).toHaveCount(
    datasets.crmRelationships.length,
  );
  await expect(more).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(summary).toBeVisible();
  await expect(toggle).toBeHidden();
});

test("long relationship details open at the title and scroll to Close on a small phone", async ({
  page,
}) => {
  const { endpoints } = buildPopulatedBodies();
  const initial = endpoints["GET /api/admin/crm/relationships"];

  const missionary = initial.rows.find(
    (row) => row.recordKind === "missionary" && row.donorId === null,
  );

  expect(missionary).toBeDefined();
  const name = "Maya Chen";

  const detail =
    "Chiang Mai, Mae Hong Son, Chiang Rai, Lampang, Lamphun, Phayao, Phrae, Nan and Uttaradit provinces in northern Thailand, supporting regional church planting, local leadership training, community literacy programs, and year-round pastoral care visits across mountain and valley congregations";

  const rows = initial.rows.map((row) => ({
    ...row,
    domain: "pledges",
    recordKind: "commitment",
    displayName: row === missionary ? name : row.displayName,
    secondaryLabel: row === missionary ? detail : row.secondaryLabel,
  }));

  await page.route(
    (url) => url.pathname === "/api/admin/crm/relationships",
    (route) => route.fulfill({ json: { ...initial, rows } }),
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(
    new URL(demoTenantPath("/crm/relationships?tab=commitments"), adminBaseURL)
      .href,
  );
  const trigger = page.getByRole("button", { name: /^Maya Chen,/u });
  await trigger.tap();
  const dialog = page.getByRole("dialog", { name });
  await waitForOverlayOpen(dialog);
  await expect(dialog).toBeFocused();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("heading", { name })).toBeInViewport({
    ratio: 1,
  });
  await expect(dialog.getByText(detail)).toBeVisible();

  const close = dialog
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button", { name: "Close" });

  await expect(close).not.toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.tap();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.tap();
  await waitForOverlayOpen(dialog);
  const closeIcon = dialog.locator('[data-slot="dialog-close"]');
  await expect(closeIcon).toBeInViewport({ ratio: 1 });
  await closeIcon.tap();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("Support search keeps the query visible and shows full assignee options", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(new URL(demoTenantPath("/support"), adminBaseURL).href);

  const card = page.locator("article").filter({
    has: page.getByRole("button", {
      name: /^Move Gift not showing in my history/,
    }),
  });

  await expect(card).toBeVisible({ timeout: 60_000 });
  const search = page.getByLabel("Search conversations", { exact: true });

  const saved = page.getByRole("button", {
    name: "Open receipts",
    exact: true,
  });

  await expect(saved).toBeVisible();
  expect
    .soft(
      await saved.evaluate((el) => {
        const outer = el.parentElement?.parentElement?.getBoundingClientRect();

        return outer && el.getBoundingClientRect().right <= outer.right + 1;
      }),
    )
    .toBe(true);
  const layout = page.getByRole("group", { name: "Inbox layout" });
  await expectTouchTarget(page.getByRole("combobox", { name: "Inbox filter" }));
  const layoutOffset = (await top(layout)) - (await top(search));
  await expectTouchTarget(search);
  await expectTouchTarget(
    page.getByRole("button", { name: "Save filter", exact: true }),
  );
  await expectTouchTarget(
    page.getByRole("button", { name: "Board", exact: true }),
  );
  await search.fill("Receipt");
  const reset = page.getByRole("button", { name: "Reset filters" });
  await expect(reset).toBeVisible();
  expect
    .soft(Math.abs((await top(layout)) - (await top(search)) - layoutOffset))
    .toBeLessThanOrEqual(1);
  expect
    .soft(await search.evaluate((el) => el.clientWidth))
    .toBeGreaterThanOrEqual(120);
  await expectTouchTarget(page.getByRole("button", { name: "Clear search" }));
  await reset.tap();
  await expect(search).toHaveValue("");
  const select = page.getByRole("combobox", { name: "Assignee filter" });
  await select.tap();
  const agent = page.getByRole("option", { name: /Dana Reyes/ });
  await expect(agent).toBeVisible();
  expect
    .soft(await agent.evaluate((el) => el.clientWidth))
    .toBeGreaterThanOrEqual(180);
  await agent.tap();
  await expect(select).toContainText("Dana Reyes");
  await reset.tap();
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(card).toBeVisible();
  const badge = card.getByText("Receipts", { exact: true });
  await expect(badge).toBeVisible();
  expect
    .soft(await badge.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  const move = card.getByRole("button", { name: /^Move / });
  await expectTouchTarget(move);
  await move.tap();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("Support settings show the first inbox control alongside the navigation, and the notice alongside the first control it is about, on a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(
    new URL(demoTenantPath("/support/settings/inbox"), adminBaseURL).href,
  );
  const signature = page.getByRole("combobox", { name: "Default signature" });
  await expect(signature).toBeVisible();

  const firstPerson = page
    .getByRole("region", { name: /^Who covers the .+ inbox$/ })
    .getByRole("checkbox")
    .first();

  await expect(firstPerson).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  await expect(
    page.getByRole("heading", { level: 1, name: "Inbox identity" }),
  ).toBeInViewport();
  const hub = page.getByRole("navigation", { name: "Support Hub section" });
  await expect(hub.getByRole("link", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("combobox", { name: "Support settings page" }),
  ).toContainText("Inbox identity");
  await expect(firstPerson).toBeInViewport({ ratio: 1 });

  const notice = page
    .getByRole("note")
    .filter({ hasText: "Saved, not applied yet" });

  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(signature).toBeInViewport({ ratio: 1 });
});

test("Support settings fit the panel between the two navigation columns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(
    new URL(demoTenantPath("/support/settings/inbox"), adminBaseURL).href,
  );

  for (const name of [
    "Default signature",
    "Default SLA policy",
    "Business hours",
  ]) {
    const select = page.getByRole("combobox", { name, exact: true });
    await expect(select).toBeVisible();
    expect
      .soft(await select.evaluate((el) => el.clientWidth))
      .toBeGreaterThanOrEqual(160);
    await select.tap();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
  }

  expect
    .soft(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(768);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(
    new URL(demoTenantPath("/support/settings/business-hours"), adminBaseURL)
      .href,
  );
  const hours = page.getByText(/America\/Chicago.*5 working days/);
  await expect(hours).toBeVisible();
  expect
    .soft(
      await hours.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1,
      ),
    )
    .toBe(true);
  const edit = page.getByRole("button", { name: "Edit Standard week" });
  await expectTouchTarget(edit);
  await edit.tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(
    new URL(demoTenantPath("/support/settings/collaborators"), adminBaseURL)
      .href,
  );
  const teammate = page.getByText(/ruth.adeyemi@example.org/).first();
  await expect(teammate).toBeVisible();
  expect
    .soft(
      await teammate.evaluate(
        (el) =>
          el.scrollHeight <= el.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1,
      ),
    )
    .toBe(true);
});

test("Administration shows each destination's full description on a phone", async ({
  page,
}) => {
  await page.goto(new URL(demoTenantPath("/settings"), adminBaseURL).href);

  const descriptions = page
    .getByRole("main")
    .getByRole("link")
    .getByRole("paragraph");

  await expect.poll(() => descriptions.count()).toBeGreaterThanOrEqual(5);
  await page.evaluate(() => document.fonts.ready);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });

    const clipped = await descriptions.evaluateAll((nodes) =>
      nodes
        .filter(
          (node) =>
            node.scrollHeight > node.clientHeight + 1 ||
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent),
    );

    expect.soft(clipped, `Clipped descriptions at ${width}px`).toEqual([]);
  }
});

test("long addresses stay inside the directory and pending invitation", async ({
  page,
}) => {
  const member = "rosemarie.fernanda.van.warmenhuizen-smith@example.test";
  const pending = "new.teammate.with.a.long.family.name@example.test";
  const tenant_id = "00000000-0000-0000-0000-000000000001";
  const date = "2026-01-18T08:20:00.000Z";
  await page.route("**/api/admin/users?*", (route) =>
    route.fulfill({
      json: {
        users: [
          {
            id: "profile-1",
            user_id: "user-1",
            membership_id: "membership-1",
            email: member,
            display_name: "Rosemarie Fernanda Van Warmenhuizen-Smith",
            tenant_id,
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
            updated_at: date,
          },
        ],
      },
    }),
  );
  await page.route("**/api/admin/members/invitations", (route) =>
    route.fulfill({
      json: {
        invitations: [
          {
            id: "invite-1",
            tenant_id,
            email: pending,
            role: "staff",
            staff_role: "development",
            is_tenant_admin: false,
            purpose: "invitation",
            delivery_mode: "email",
            status: "issued",
            mail_delivery: "sent",
            created_at: date,
            expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(
    new URL(demoTenantPath("/settings/teams"), adminBaseURL).href,
  );

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });

    for (const email of [member, pending]) {
      const label = page.getByText(email, { exact: true }).first();
      await expect(label).toBeVisible();
      await expect
        .configure({ soft: true })
        .poll(
          () =>
            label.evaluate((el) => {
              const container = el.closest("td,li");
              const rect = container?.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(el);

              return (
                rect &&
                range.getBoundingClientRect().right <= rect.right - 4 &&
                el.scrollHeight <= el.clientHeight + 1
              );
            }),
          { timeout: 1500 },
        )
        .toBe(true);
    }

    expect
      .soft(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(width);
  }

  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Invite member", exact: true }).tap();
  const invite = page.getByRole("dialog", { name: "Invite member" });
  await waitForOverlayOpen(invite);
  const membership = invite.getByRole("combobox", { name: "Membership class" });
  const subrole = invite.getByRole("combobox", { name: "Staff sub-role" });
  await expect
    .soft(membership.locator("[data-slot=select-value]"))
    .toHaveText("Staff");
  await expect
    .soft(subrole.locator("[data-slot=select-value]"))
    .toHaveText("Fundraising");
  await membership.tap();
  await page.getByRole("option", { name: "Missionary", exact: true }).tap();
  await expect(membership.locator("[data-slot=select-value]")).toHaveText(
    "Missionary",
  );
  await expect(subrole).toBeHidden();
  await membership.tap();
  await page.getByRole("option", { name: "Staff", exact: true }).tap();
  await expect(subrole).toBeVisible();
  expect.soft(await top(invite)).toBeGreaterThanOrEqual(8);
  expect
    .soft(await invite.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(560);
  await invite.getByRole("button", { name: "Cancel" }).tap();
  await expect(invite).toBeHidden();
  await page
    .getByRole("button", { name: "Change role", exact: true })
    .first()
    .tap();
  const change = page.getByRole("dialog");
  await waitForOverlayOpen(change);
  const close = change.getByRole("button", { name: "Close", exact: true });

  const closeLeft = await close.evaluate(
    (el) => el.getBoundingClientRect().left,
  );

  const title = change.getByRole("heading", { name: /Change role for/ });
  expect
    .soft(
      await title.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);

        return range.getBoundingClientRect().right;
      }),
    )
    .toBeLessThanOrEqual(closeLeft - 4);
  await expect
    .soft(
      change
        .getByRole("combobox", { name: "Staff sub-role" })
        .locator("[data-slot=select-value]"),
    )
    .toHaveText("Finance");
  await change.getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(change).toBeHidden();
});

test("pinned fund amounts do not run into the next card", async ({ page }) => {
  await page.route("**/api/admin/mission-control/needs-attention", (route) =>
    route.fulfill({ json: { groups: [], items: [] } }),
  );
  await home(page, 320, 640);
  const pins = page.getByRole("region", { name: "Pinned organization funds" });
  const totals = pins.getByText("$2,397,706.08", { exact: true });
  await expect(totals).toHaveCount(3);

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .configure({ soft: true })
      .poll(
        () =>
          totals.evaluateAll((values) =>
            values.every((value) => {
              const card = value
                .closest('[data-slot="metric-card"]')
                ?.getBoundingClientRect();

              const range = document.createRange();
              range.selectNodeContents(value);

              return (
                card &&
                range.getClientRects().length === 1 &&
                range.getBoundingClientRect().right <= card.right - 8
              );
            }),
          ),
        { timeout: 2000 },
      )
      .toBe(true);

    const aligned = await totals.evaluateAll((items) => {
      const topByRow = new Map<number, number>();

      return items.every((item) => {
        const card = item.closest('[data-slot="metric-card"]');

        if (!card) {
          return false;
        }

        const row = card.getBoundingClientRect().top;
        const itemTop = item.getBoundingClientRect().top;
        const first = topByRow.get(row) ?? itemTop;
        topByRow.set(row, first);

        return Math.abs(itemTop - first) <= 1;
      });
    });

    expect.soft(aligned).toBe(true);
  }
});

for (const width of [320, 768, 1024]) {
  test(`pending follow-ups keep shortcuts in place at ${width}px`, async ({
    page,
  }) => {
    const {
      promise: reply,
      resolve: releaseReply,
    }: PromiseWithResolvers<void> = Promise.withResolvers();

    await page.route(
      "**/api/admin/mission-control/needs-attention",
      async (route) => {
        await reply;
        await route.fulfill({
          json: {
            groups: followUps.map((group) => ({ ...group, items: [] })),
            items: [],
          },
        });
      },
    );
    const shortcuts = page.getByRole("region", { name: "Quick actions" });

    const loading = page.getByRole("status", {
      name: "Checking for follow-ups",
    });

    let before: number;

    try {
      await home(page, width, 900);
      await expect.soft(loading).toBeVisible({ timeout: 2500 });
      await expect(shortcuts).toBeVisible();
      before = await top(shortcuts);
    } finally {
      releaseReply();
    }

    const summary = page.getByRole("region", { name: "Needs attention" });
    await expect(summary).toBeVisible();
    await expect(loading).toHaveCount(0);
    expect
      .soft(Math.abs((await top(shortcuts)) - before))
      .toBeLessThanOrEqual(12);
    const links = summary.getByRole("list").getByRole("link");
    await expect(links).toHaveCount(3);

    const heights = await links.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().height),
    );

    expect
      .soft(Math.max(...heights) - Math.min(...heights))
      .toBeLessThanOrEqual(1);

    const collision = await links.evaluateAll((items) =>
      items.some((link) => {
        const icon = link.querySelector('[data-slot="item-actions"] svg');
        const badge = link.querySelector('[data-slot="badge"]');

        return (
          !icon ||
          !badge ||
          badge.getBoundingClientRect().right + 4 >
            icon.getBoundingClientRect().left
        );
      }),
    );

    expect.soft(collision).toBe(false);
  });
}

test("phone navigation separates page links, section toggles, and search controls", async ({
  page,
}) => {
  await page.route("**/api/admin/mission-control/needs-attention", (route) =>
    route.fulfill({ json: { groups: [], items: [] } }),
  );
  await home(page, 320, 640);

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  const toggle = button("Toggle Sidebar");
  const search = button("Search pages and records in Mission Control");
  const account = page.getByRole("button", { name: /Open profile menu$/ });

  for (const control of [toggle, search, account]) {
    await expectTouchTarget(control);
  }

  await account.tap();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await toggle.tap();
  const drawer = page.getByRole("dialog");
  await waitForOverlayOpen(drawer);
  const show = button("Show CRM pages");
  await expectTouchTarget(show);
  const crm = drawer.getByRole("link", { name: "CRM", exact: true });
  await expect(crm).toBeVisible();
  const linkBounds = await controlBounds(crm);
  const toggleBounds = await controlBounds(show);
  expect
    .soft(linkBounds.x + linkBounds.width)
    .toBeLessThanOrEqual(toggleBounds.x);
  expect.soft(Math.abs(linkBounds.y - toggleBounds.y)).toBeLessThanOrEqual(1);
  await show.tap();
  await expect(button("Hide CRM pages")).toBeVisible();
  await expect(
    drawer.getByRole("link", { name: "Relationships", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await search.tap();

  const dialog = page.getByRole("dialog", {
    name: "Mission Control navigation",
  });

  await waitForOverlayOpen(dialog);
  await expectTouchTarget(dialog.getByRole("button", { name: "Close" }));
  const fundName = dialog.getByText(fund, { exact: true });
  await expect(fundName).toBeVisible();
  expect
    .soft(await fundName.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBe(true);

  const input = dialog.getByRole("combobox", {
    name: "Search Mission Control pages and records",
  });

  const close = dialog.getByRole("button", { name: "Close" });
  const field = await controlBounds(input);
  const dismiss = await controlBounds(close);
  expect.soft(field.x + field.width).toBeLessThanOrEqual(dismiss.x);
  expect
    .soft(
      Math.abs(field.y + field.height / 2 - (dismiss.y + dismiss.height / 2)),
    )
    .toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 568, height: 320 });
  expect.soft(await top(dialog)).toBeGreaterThanOrEqual(8);
  expect
    .soft(await dialog.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(312);
  await input.fill("contributions");
  await expect(
    dialog.getByRole("option", { name: /Contributions/ }).first(),
  ).toBeVisible();
  await close.tap();
  await expect(dialog).toBeHidden();
  await expect(search).toBeFocused();
});

test("all staff page names fit beside the section buttons on a tablet", async ({
  page,
}) => {
  await home(page, 768, 1024);

  const label = page
    .getByRole("link", { name: "Ministry Updates", exact: true })
    .first()
    .locator("span")
    .last();

  await expect(label).toBeVisible();
  expect(
    await label.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test("the automation failure filter and the rule it identifies fit a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const ruleName = "giving.failed-card-follow-up";
  await page.goto(new URL(demoTenantPath("/automations"), adminBaseURL).href);
  const show = page.getByRole("button", { name: "Show the failing rule" });
  await expectTouchTarget(show);
  await page.evaluate(() => document.fonts.ready);

  const card = page
    .locator('[data-slot="metric-card"]')
    .filter({ hasText: "Failed rule runs" });

  expect
    .soft(await card.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await show.tap();
  const heading = page.getByRole("heading", { name: "Automation rules" });
  await expect(heading).toBeFocused();

  const bar = page
    .locator("header")
    .filter({ has: page.getByRole("button", { name: "Open profile menu" }) });

  const barBottom = await bar.evaluate(
    (el) => el.getBoundingClientRect().bottom,
  );

  expect.soft(await top(heading)).toBeGreaterThanOrEqual(barBottom);
  const rule = page.getByText(ruleName, { exact: true });
  await expect(rule).toBeVisible();
  expect
    .soft(await rule.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(
    page.getByText("giving.thank-you-email", { exact: true }),
  ).toHaveCount(0);
  await card.getByRole("button", { name: "Show all rules" }).tap();
  await expect(
    page.getByText("giving.thank-you-email", { exact: true }),
  ).toBeVisible();
});

test("report filters and summary stay inside the viewport when the staff sidebar opens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(new URL(demoTenantPath("/reports"), adminBaseURL).href);
  const summary = page.getByRole("button", { name: "Summary", exact: true });
  const period = page.getByRole("combobox", { name: "Period" });
  const csv = page.getByRole("button", { name: "Export CSV", exact: true });
  await expect(summary).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  for (const width of [768, 820, 1024, 1280, 640, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .configure({ soft: true })
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
        timeout: 2000,
      })
      .toBe(width);
    expect
      .soft(
        await page
          .getByRole("heading", { name: "Reports", level: 1 })
          .evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBeGreaterThanOrEqual(104);

    for (const target of [period, summary, csv]) {
      await expectTouchTarget(target);
      expect
        .soft(await target.evaluate((el) => el.getBoundingClientRect().right))
        .toBeLessThanOrEqual(width);
    }
  }

  await period.tap();
  await page.getByRole("option", { name: "Last 12 months" }).tap();
  await expect(period.locator("[data-slot=select-value]")).toHaveText(
    "Last 12 months",
  );
  await summary.tap();
  const modal = page.getByRole("dialog", { name: "Giving summary" });
  await waitForOverlayOpen(modal);

  for (const [width, height] of [
    [320, 568],
    [568, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    expect.soft(await top(modal)).toBeGreaterThanOrEqual(8);
    expect
      .soft(await modal.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(height - 8);
  }

  await modal.getByRole("button", { name: "Close", exact: true }).first().tap();
  await expect(modal).toBeHidden();
});

test("on a phone each fund shows its name, status, and actions together", async ({
  page,
}) => {
  const fundName = fund.padEnd(160, "A");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route(
    (url) => url.pathname === "/api/admin/organization-funds",
    (route) =>
      route.fulfill({
        json: {
          funds: [
            {
              id: "c1000000-0000-4000-8000-000000000001",
              name: fundName,
              fund_kind: "organization",
              public_visibility: "listed",
              restriction_class: "purpose_restricted",
              public_note: "Published on the ministry site.",
              is_active: true,
              shortcut_rank: 1,
              currency: "usd",
              deductibility_policy: "has_goods_services",
              goods_services_fmv: 5000,
              quid_pro_quo: "A dinner for two",
              in_kind_description: null,
              fund_code: "fund-c1000000000040008000000000000001",
              fund_code_fixed: true,
            },
          ],
        },
      }),
  );
  await page.route(
    (url) =>
      url.pathname === "/api/admin/organization-funds/deductibility-defaults",
    (route) =>
      route.fulfill({
        json: {
          tenant_default: null,
          legal_entities: [
            {
              id: "e1000000-0000-4000-8000-000000000001",
              name: "Example Mission Inc.",
              currency: "usd",
              deductibility_policy: "fully_deductible",
            },
          ],
        },
      }),
  );
  await page.goto(
    new URL(demoTenantPath("/settings/funds"), adminBaseURL).href,
  );
  const list = page.getByRole("list", { name: "All funds" });
  const label = list.getByText(fundName, { exact: true });
  await expect(label).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect
    .soft(await label.evaluate((el) => el.getBoundingClientRect().width))
    .toBeGreaterThan(160);
  const facts = list.getByText(/Listed publicly/);
  await expect(facts).toBeVisible();
  expect
    .soft(await facts.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(1);
  expect
    .soft(await facts.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await list
    .getByRole("button", { name: `Change visibility of ${fundName}` })
    .tap();
  const dialog = page.getByRole("dialog");
  await waitForOverlayOpen(dialog);
  expect.soft(await top(dialog)).toBeGreaterThanOrEqual(8);
  expect
    .soft(await dialog.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(632);
  expect
    .soft(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toBeHidden();

  await list
    .getByRole("button", { name: `What donors receive: ${fundName}` })
    .tap();
  await waitForOverlayOpen(dialog);
  expect.soft(await top(dialog)).toBeGreaterThanOrEqual(8);
  expect
    .soft(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(dialog.getByLabel("Fair market value (USD)")).toHaveValue(
    "50.00",
  );
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toBeHidden();

  await list.getByRole("button", { name: `Close ${fundName}` }).tap();
  const confirmation = page.getByRole("alertdialog");
  await waitForOverlayOpen(confirmation);
  await expect(confirmation.getByText(/You can’t reopen/)).toBeInViewport();
  expect
    .soft(await confirmation.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await confirmation.getByRole("button", { name: "Cancel" }).tap();
  await expect(confirmation).toBeHidden();
});

for (const width of [375, 1280]) {
  test(`AL-696: staff see every kind of fund and close a worker's fund at ${width}px`, async ({
    page,
  }) => {
    const refusal =
      "This fund still has an active monthly gift, so it cannot be closed yet.";

    const workerFund = "c1000000-0000-4000-8000-000000000012";

    const rows = [
      ["organization", "General Fund", "general", "unrestricted"],
      ["missionary", "Worker 12", "field-one", null],
      ["missionary", "Worker 12", "field-two", null],
      ["project", "Clean Water", "water", null],
      ["campaign", "Year End", "year-end", null],
      ["other", "Relief", "relief", null],
    ] as const;

    const sent: unknown[] = [];
    let closed = false;

    await page.route(
      (url) => url.pathname === "/api/admin/organization-funds",
      (route) =>
        route.fulfill({
          json: {
            funds: rows.map(([kind, name, code, restriction], index) => ({
              id: `c1000000-0000-4000-8000-00000000001${index}`,
              name,
              fund_kind: kind,
              public_visibility:
                kind === "organization" ? "hidden" : "direct_link_only",
              restriction_class: restriction,
              public_note: null,
              is_active: !(closed && code === "field-two"),
              shortcut_rank: null,
              currency: "usd",
              deductibility_policy: null,
              goods_services_fmv: null,
              quid_pro_quo: null,
              in_kind_description: null,
              fund_code: code,
              fund_code_fixed: false,
            })),
          },
        }),
    );
    await page.route(
      (url) =>
        url.pathname === "/api/admin/organization-funds/deductibility-defaults",
      (route) =>
        route.fulfill({ json: { tenant_default: null, legal_entities: [] } }),
    );
    await page.route(
      (url) =>
        url.pathname === `/api/admin/organization-funds/${workerFund}/close`,
      (route) => {
        sent.push(route.request().postDataJSON());

        if (sent.length === 1) {
          return route.fulfill({ status: 409, json: { error: refusal } });
        }

        closed = true;

        return route.fulfill({ json: { fund: { id: workerFund } } });
      },
    );

    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      new URL(demoTenantPath("/settings/funds"), adminBaseURL).href,
    );
    const list = page.getByRole("list", { name: "All funds" });
    const items = list.getByRole("listitem");
    await expect(items).toHaveCount(rows.length, { timeout: 60_000 });

    for (const [index, kind] of [
      "Organization fund · Unrestricted · Hidden",
      "Missionary fund · Restriction: Not recorded · Open",
      "Missionary fund · Restriction: Not recorded · Open",
      "Project fund · Restriction: Not recorded · Open",
      "Campaign · Restriction: Not recorded · Open",
      "Other fund · Restriction: Not recorded · Open",
    ].entries()) {
      await expect(items.nth(index)).toContainText(kind);
    }

    await expect(list.getByRole("button", { name: /^Edit / })).toHaveCount(1);
    await expect(list.getByRole("button", { name: /^Pin / })).toHaveCount(1);
    await expect(
      list.getByRole("button", { name: /^Change visibility/ }),
    ).toHaveCount(1);
    await expect(list.getByRole("button", { name: /^Close / })).toHaveCount(6);
    expect
      .soft(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      )
      .toBeLessThanOrEqual(1);

    await list
      .getByRole("button", { name: "Close Worker 12 (field-two)" })
      .focus();
    await page.keyboard.press("Enter");

    const confirmation = page.getByRole("alertdialog", {
      name: "Close Worker 12 (field-two)?",
    });

    await waitForOverlayOpen(confirmation);
    await expect(
      confirmation.getByText("Closing can’t be undone."),
    ).toBeInViewport();
    await expect(
      confirmation.getByText(
        "Gifts made on the page of Worker 12 name the worker and not this fund, so they go on.",
      ),
    ).toBeVisible();
    expect.soft(await top(confirmation)).toBeGreaterThanOrEqual(8);
    expect
      .soft(
        await confirmation.evaluate((el) => el.getBoundingClientRect().bottom),
      )
      .toBeLessThanOrEqual(792);
    expect
      .soft(
        await confirmation.evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBeLessThanOrEqual(1);

    await confirmation
      .getByRole("textbox", { name: "Reason" })
      .fill("Moved home");
    await confirmation.getByRole("button", { name: "Close fund" }).click();
    await expect(confirmation.getByText(refusal)).toBeInViewport();
    await confirmation.getByRole("button", { name: "Close fund" }).click();
    await expect(confirmation).toBeHidden();
    expect(sent).toEqual([{ reason: "Moved home" }, { reason: "Moved home" }]);
    await expect(items.nth(2)).toContainText(
      "Restriction: Not recorded · Closed",
    );
    await expect(
      list.getByRole("button", { name: "Close Worker 12 (field-two)" }),
    ).toHaveCount(0);
  });
}

for (const width of [320, 375, 1280]) {
  test(`AL-696: staff read and change a fund's code by keyboard at ${width}px`, async ({
    page,
  }) => {
    const openId = "c1000000-0000-4000-8000-000000000001";

    const codes = [
      { id: openId, name: "Clean Water", code: "a".repeat(64), fixed: false },
      {
        id: "c1000000-0000-4000-8000-000000000002",
        name: "General Fund",
        code: "fund-c1000000000040008000000000000002",
        fixed: true,
      },
    ];

    const sent: unknown[] = [];

    await page.route(
      (url) => url.pathname === "/api/admin/organization-funds",
      (route) =>
        route.fulfill({
          json: {
            funds: codes.map((item) => ({
              id: item.id,
              name: item.name,
              fund_kind: "organization",
              public_visibility: "hidden",
              restriction_class: "unrestricted",
              public_note: null,
              is_active: true,
              shortcut_rank: null,
              currency: "usd",
              deductibility_policy: null,
              goods_services_fmv: null,
              quid_pro_quo: null,
              in_kind_description: null,
              fund_code: item.code,
              fund_code_fixed: item.fixed,
            })),
          },
        }),
    );
    await page.route(
      (url) =>
        url.pathname === "/api/admin/organization-funds/deductibility-defaults",
      (route) =>
        route.fulfill({ json: { tenant_default: null, legal_entities: [] } }),
    );
    await page.route(
      (url) => url.pathname === `/api/admin/organization-funds/${openId}`,
      (route) => {
        sent.push(route.request().postDataJSON());

        return route.fulfill({ json: { fund: { id: openId } } });
      },
    );

    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      new URL(demoTenantPath("/settings/funds"), adminBaseURL).href,
    );
    const list = page.getByRole("list", { name: "All funds" });
    await expect(list.getByText(`Code: ${"a".repeat(64)}`)).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      list.getByText(
        "Code: fund-c1000000000040008000000000000002 (can no longer change)",
      ),
    ).toBeVisible();
    expect
      .soft(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      )
      .toBeLessThanOrEqual(1);

    const edit = list.getByRole("button", { name: "Edit Clean Water" });
    await edit.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Edit Clean Water" });
    await waitForOverlayOpen(dialog);
    await expect(
      dialog.getByRole("textbox", { name: "Name", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    const code = dialog.getByRole("textbox", { name: "Code" });
    await expect(code).toBeFocused();
    await expect(code).toHaveAccessibleDescription(
      /You can change it until a gift or monthly sign-up names this fund\.$/,
    );
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("-water");
    await page.keyboard.press("Enter");
    await expect(code).toBeFocused();
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await expect(code).toHaveAccessibleDescription(
      /^Use 1 to 64 lowercase letters/,
    );
    expect
      .soft(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("water");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    expect(sent).toEqual([{ fundCode: "water" }]);

    await list.getByRole("button", { name: "Edit General Fund" }).focus();
    await page.keyboard.press("Enter");
    const fixed = page.getByRole("dialog", { name: "Edit General Fund" });
    await waitForOverlayOpen(fixed);
    const fixedCode = fixed.getByRole("textbox", { name: "Code" });
    await expect(fixedCode).toHaveAttribute("readonly", "");
    await expect(fixedCode).toHaveAccessibleDescription(
      "A gift or monthly sign-up already names this fund, so its code can no longer change.",
    );
    await page.keyboard.press("Escape");
    await expect(fixed).toBeHidden();
  });
}

test("an overview fits the location pins, including more than one place at one point", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });

  const locations = [
    { title: "Kibera clinic", lat: -1.3133, lng: 36.7876 },
    { title: "Kibera meeting room", lat: -1.3133, lng: 36.7876 },
    { title: "Quito studio", lat: -0.18, lng: -78.47 },
    { title: "Chiang Mai center", lat: 18.79, lng: 98.98 },
  ].map((location, i) => ({
    ...location,
    id: `5b0c3a52-4c1e-4c47-9a39-3f1f5e0b9d1${i}`,
    tenant_id: "00000000-0000-0000-0000-000000000001",
    type: "custom",
    linked_id: null,
    summary: null,
    image_public_id: null,
    status: "published",
    sort_key: i,
    created_at: "2026-03-31T00:00:00Z",
    updated_at: "2026-04-03T00:00:00Z",
  }));

  await page.route("https://basemaps.cartocdn.com/**", (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [{ id: "background", type: "background" }],
      },
    }),
  );
  await page.route("**/api/admin/locations", (route) =>
    route.fulfill({
      json: { locations, linkedEntities: { missionaries: [], projects: [] } },
    }),
  );
  await page.goto(
    new URL(demoTenantPath("/mobilize/locations"), adminBaseURL).href,
  );
  const map = page.locator(".maplibregl-map");
  const markers = map.locator(".map-marker-container");
  await expect(markers.first()).toBeVisible({ timeout: 90_000 });
  const group = map.getByRole("button", { name: "Choose from 2 locations" });

  const inside = () =>
    map.evaluate((node) => {
      const box = node.getBoundingClientRect();

      return [...node.querySelectorAll(".map-marker-container")].every(
        (marker) => {
          const r = marker.getBoundingClientRect();

          return (
            r.width >= 44 &&
            r.height >= 44 &&
            r.left >= box.left &&
            r.top >= box.top &&
            r.right <= box.right &&
            r.bottom <= box.bottom
          );
        },
      );
    });

  for (const width of [320, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .configure({ soft: true })
      .poll(inside, { timeout: 3500 })
      .toBe(true);
  }

  await expect(markers).toHaveCount(3, { timeout: 5000 });
  await expectTouchTarget(group);
  await expectTouchTarget(map.getByRole("button", { name: "Zoom in" }));
  await group.tap();
  const picker = page.getByRole("dialog", { name: "Choose a location" });
  await expect(picker).toBeVisible();
  await expect(
    picker.getByRole("button", { name: /Kibera clinic/ }),
  ).toBeVisible();
  await picker.getByRole("button", { name: /Kibera meeting room/ }).tap();
  const editor = page.getByRole("dialog", { name: "Edit location" });
  await expect(editor).toBeVisible();
  await expect(
    editor.locator('input[value="Kibera meeting room"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await map.getByRole("button", { name: "Edit Quito studio" }).tap();
  await expect(editor.locator('input[value="Quito studio"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await page.setViewportSize({ width: 320, height: 640 });
  await page
    .getByRole("button", { name: "Add location", exact: true })
    .first()
    .tap();
  const add = page.getByRole("dialog", { name: "Add location" });
  await waitForOverlayOpen(add);
  const title = add.getByLabel("Title", { exact: true });
  await expectTouchTarget(title);
  expect
    .soft(await title.evaluate((el) => el.clientWidth))
    .toBeGreaterThanOrEqual(245);

  for (const field of ["Latitude", "Longitude"]) {
    const coordinate = add.getByLabel(field, { exact: true });
    await expect(coordinate).toBeEditable();
    await expectTouchTarget(coordinate);
  }

  await add.getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(add).toBeHidden();
});
