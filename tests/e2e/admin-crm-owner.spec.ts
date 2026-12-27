import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { adminBaseURL } from "./base-urls";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { demoTenantPath } from "./helpers/tenant-address";
import { expectTouchTarget } from "./helpers/touch";

import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";

const ownerLabel = "Owner (assigned missionary)";
const unavailable = "Assigned (name unavailable)";
const earlier = "2026-10-10T06:00:00.123400Z";
const later = "2026-10-10T06:00:00.123401Z";
const crm = new URL(demoTenantPath("/crm"), adminBaseURL);

const row = {
  id: "3067aeb2-e105-4d47-ba89-000000000002",
  recordType: "individual",
  displayName: "Quinn Reed",
  title: null,
  primaryOrganization: null,
  primaryContactLine: null,
  location: "Austin, TX",
  lifecycleStatus: "active",
  lastGiftAt: earlier,
  lifetimeGiving: 14_700,
  fundsGivenToSummary: null,
  lastTouchAt: earlier,
  nextTaskSummary: null,
  portalAccessLabel: "none",
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  ownerAssignmentId: "3067aeb2-e105-4d47-ba89-000000000032",
  avatarUrl: null,
  email: null,
  phone: null,
  notesPreview: null,
  createdAt: earlier,
  updatedAt: earlier,
} satisfies CrmGridRow;

const cleared = {
  donor: {
    id: row.id,
    name: "Quinn from detail",
    title: null,
    email: null,
    phone: null,
    organization: null,
    location: null,
    status: row.lifecycleStatus,
    type: row.recordType,
    profileId: null,
    missionaryName: null,
    ownerAssignmentId: null,
    notesPreview: null,
    tags: [],
    avatarUrl: null,
    createdAt: earlier,
    updatedAt: later,
  },
  giftHistory: [],
  giftHistoryTruncated: false,
  timelineActivityTruncated: false,
  timelineCommunicationTruncated: false,
  timeline: [],
  duplicateWarnings: [],
  support: {
    lifetimeGivingCents: row.lifetimeGiving,
    lastGiftAt: earlier,
    activeRecurringCommitments: 0,
    lapsedCommitments: 0,
    atRiskCommitments: 0,
    byFund: [],
    byMissionary: [
      {
        missionaryId: row.ownerAssignmentId,
        missionaryName: "Gift Recipient",
        amountCents: 14_700,
      },
    ],
  },
  privacy: {
    roleGate: "staff",
    restrictedNotesVisible: false,
    missionaryContactDataExposed: false,
  },
  reconciliation: { crmWriteMode: "disabled", platformPaymentTruth: true },
} satisfies CrmDonorDetailResponse;

test.use({ reducedMotion: "reduce" });

test.beforeEach(async ({ page, context }) => {
  await hideNextDevOverlay(context);

  const session = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  expect(session).toMatchObject({ ok: true, synthetic: true });
  await page.route("**/api/admin/crm/tags*", (route) =>
    route.fulfill({ json: { tags: [] } }),
  );
});

function list(record: CrmGridRow) {
  return {
    rows: [record],
    hasMore: false,
    nextCursor: null,
    limit: 50,
    sort: { field: "lastTouchAt", direction: "desc" },
    filters: {
      recordTypes: [],
      lifecycleStatuses: [],
      tags: [],
      hasPortal: null,
    },
  };
}

async function expectLabelFits(label: Locator) {
  await expect(label).toBeVisible();
  await label.scrollIntoViewIfNeeded();

  const geometry = await label.evaluate(async (element) => {
    await document.fonts.ready;
    const lastChild = element.lastChild;

    if (!lastChild) {
      throw new Error("Expected label text");
    }

    const range = document.createRange();
    range.selectNodeContents(lastChild);
    const bounds = element.getBoundingClientRect();
    const lines = [...range.getClientRects()];

    return {
      width: element.clientWidth,
      contentWidth: element.scrollWidth,
      height: element.clientHeight,
      contentHeight: element.scrollHeight,
      fits:
        lines.length > 0 &&
        lines.every(
          (line) =>
            line.left >= bounds.left - 1 &&
            line.right <= bounds.right + 1 &&
            line.top >= bounds.top - 1 &&
            line.bottom <= bounds.bottom + 1,
        ),
    };
  });

  expect.soft(geometry).toMatchObject({ fits: true });
  expect.soft(geometry.contentWidth).toBeLessThanOrEqual(geometry.width);
  expect.soft(geometry.contentHeight).toBeLessThanOrEqual(geometry.height);
}

async function expectOwnerLayoutAtWidth(
  page: Page,
  width: number,
  owner: Locator,
) {
  const header = page.getByRole("columnheader", { name: "Owner" });

  if (width === 1920) {
    await expect(header).toBeVisible();
    await expect(
      page.getByRole("cell", { name: unavailable, exact: true }),
    ).toBeVisible();

    return;
  }

  await expect(header).toHaveCount(0);
  await expect(owner).toHaveText(`Owner: ${unavailable}`);
}

test("the virtual CRM table retries the failed cursor and keeps both records", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const next = {
    ...row,
    id: "3067aeb2-e105-4d47-ba89-000000000003",
    displayName: "Harper Cole",
  };

  let recovered = false;
  const cursors: (string | null)[] = [];

  await page.route("**/api/admin/crm/records?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("after");

    if (recovered) {
      cursors.push(cursor);
    }

    if (cursor === null) {
      return route.fulfill({
        json: { ...list(row), hasMore: true, nextCursor: "page/2+" },
      });
    }

    return recovered
      ? route.fulfill({ json: list(next) })
      : route.fulfill({ status: 503, json: { error: "Unavailable" } });
  });

  await page.goto(crm.href, { waitUntil: "domcontentloaded" });
  const table = page.getByRole("table");
  const retry = page.getByRole("alert").getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible({ timeout: 60_000 });
  await expect(table.getByText(row.displayName)).toBeVisible();
  recovered = true;
  await retry.click();
  await expect(table.getByText(next.displayName)).toBeVisible();
  await expect(table.getByText(row.displayName)).toBeVisible();
  await expect(retry).toBeHidden();
  expect(cursors).toEqual(["page/2+"]);
});

test.describe("CRM touch controls", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 640 },
  });

  test("the record name stays visible while staff write a note", async ({
    page,
  }) => {
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({ json: list(row) }),
    );
    await page.route(`**/api/admin/crm/records/${row.id}`, (route) =>
      route.fulfill({
        json: {
          ...cleared,
          donor: { ...cleared.donor, name: row.displayName },
        },
      }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: row.displayName, exact: true })
      .tap();

    const dialog = page.getByRole("dialog", { name: row.displayName });
    const note = dialog.getByRole("textbox", { name: "Add a note" });
    await note.tap();
    await expect(note).toBeFocused();
    await expect(note).toBeInViewport();
    await expect(
      dialog.getByRole("heading", { name: row.displayName, level: 2 }),
    ).toBeInViewport({ ratio: 1 });
  });

  for (const [view, width] of [
    ["table", 320],
    ["board", 390],
    ["table", 768],
  ] as const) {
    test(`the ${view} shows the donor report scope before a tap at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.route("**/api/admin/crm/records?*", (route) =>
        route.fulfill({ json: list(row) }),
      );
      const url = new URL(crm);
      url.search = new URLSearchParams({
        q: "Quinn",
        status: "active",
        view,
      }).toString();
      await page.goto(url.href, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("searchbox", { name: "Search CRM records" }),
      ).toHaveValue("Quinn", { timeout: 90_000 });
      const report = page.getByRole("button", { name: "Export donor report" });
      const scope = page.getByText("Search and filters don't apply.");
      await expect(scope).toBeInViewport({ ratio: 1 });
      await expectLabelFits(scope);
      await expect(report).toHaveAccessibleDescription(
        /CSV.*giving by donor.*Search and filters don't apply/,
      );
      await expect(report).toBeInViewport({ ratio: 1 });
    });
  }

  test("a narrow screen shows card placeholders before scripts arrive", async ({
    page,
  }) => {
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({ json: list(row) }),
    );
    let releaseScripts: () => void = () => undefined;

    const scripts = new Promise<void>((resolve) => {
      releaseScripts = resolve;
    });

    await page.route(
      (url) => url.pathname.endsWith(".js"),
      async (route) => {
        await scripts;
        await route.continue();
      },
    );

    const panel = page.getByRole("region", {
      name: "CRM records",
      exact: true,
    });

    try {
      await page.goto(crm.href, { waitUntil: "commit" });
      await expect(panel).toBeVisible();
      await expect.soft(panel.getByRole("table")).toBeHidden({ timeout: 2000 });
      await expect
        .soft(
          panel.locator('[aria-busy="true"] [data-slot="skeleton"]').first(),
        )
        .toBeVisible({ timeout: 2000 });
    } finally {
      releaseScripts();
    }

    await expect(
      panel.getByRole("button", { name: row.displayName, exact: true }),
    ).toBeVisible({ timeout: 90_000 });
    await expect(panel.locator('[data-slot="skeleton"]')).toHaveCount(0);
  });

  test("staff can read both view labels before tapping to switch", async ({
    page,
  }) => {
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({ json: list(row) }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });
    const views = page.getByRole("group", { name: "CRM view" });
    const table = views.getByRole("button", { name: /table/i });
    const board = views.getByRole("button", { name: /board by status/i });
    await expect(views).toBeVisible({ timeout: 90_000 });
    await expect(table).toHaveText("Table");
    await expect(board).toHaveText("Board by status");
    await expect(table).toBeInViewport({ ratio: 1 });
    await expect(board).toBeInViewport({ ratio: 1 });
    await expectTouchTarget(table);
    await expectLabelFits(table);
    await expectLabelFits(board);

    await board.tap();
    await expect(page.getByRole("region", { name: "CRM board" })).toBeVisible();
    await board.press("ArrowLeft");
    await expect(table).toBeFocused();
    await table.press("Enter");
    await expect(
      page.getByRole("region", { name: "CRM records" }),
    ).toBeVisible();
  });

  test("the owner, status and lifetime total stay inside the record card", async ({
    page,
  }) => {
    const owner = "Priya Nair";
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({
        json: list({
          ...row,
          assignedMissionaryName: owner,
          lifetimeGiving: 123_456_789,
        }),
      }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });

    const card = page.getByRole("listitem").filter({
      has: page.getByRole("button", { name: row.displayName, exact: true }),
    });

    await expect(card).toBeVisible({ timeout: 90_000 });
    await page.evaluate(() => document.fonts.ready);
    await expectLabelFits(card.getByTitle(owner, { exact: true }));
    const total = card.getByText("$1,234,567.89", { exact: true });
    await expect(total).toBeVisible();
    const right = await card.evaluate((el) => el.getBoundingClientRect().right);
    expect
      .soft(await total.evaluate((el) => el.getBoundingClientRect().right))
      .toBeLessThanOrEqual(right - 8);
    await expectTouchTarget(
      page.getByRole("searchbox", { name: "Search CRM records" }),
    );

    for (const name of [
      "Refresh",
      "Export donor report",
      "Show CRM kanban board by status",
      `CRM actions for ${row.displayName}`,
    ]) {
      await expectTouchTarget(page.getByRole("button", { name, exact: true }));
    }

    await card
      .getByRole("button", { name: `CRM actions for ${row.displayName}` })
      .tap();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("the phone board reveals the full focused card across lanes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const active = { ...row, assignedMissionaryName: "Jordan Hale" };

    const atRisk = {
      ...active,
      id: "3067aeb2-e105-4d47-ba89-000000000003",
      displayName: "Casey Brooks",
      lifecycleStatus: "at_risk",
      lifetimeGiving: 139_600,
    };

    const lapsed = {
      ...active,
      id: "3067aeb2-e105-4d47-ba89-000000000004",
      displayName: "Rowan Turner",
      lifecycleStatus: "lapsed",
      lifetimeGiving: 102_200,
    };

    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({
        json: { ...list(active), rows: [active, atRisk, lapsed] },
      }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });
    await expect(
      page.getByText(active.displayName, { exact: true }),
    ).toBeVisible({ timeout: 90_000 });
    await page
      .getByRole("button", { name: "Show CRM kanban board by status" })
      .tap();

    const board = page.getByRole("region", { name: "CRM board" });
    const first = board.getByRole("button", { name: active.displayName });
    const next = board.getByRole("button", { name: atRisk.displayName });
    const total = board.getByText("$1,396.00", { exact: true });

    await expect(first).toBeVisible({ timeout: 90_000 });
    await page.evaluate(() => document.fonts.ready);
    await expect(
      board.getByText("Scroll sideways for At risk and Lapsed"),
    ).toBeVisible();
    await expect.soft(total).not.toBeInViewport();
    await first.press("Tab");
    await expect(next).toBeFocused();
    await expect.soft(next).toBeInViewport({ ratio: 1 });
    await expect(total).toBeInViewport({ ratio: 1 });
    await next.press("Shift+Tab");
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
  });

  test("the tablet table keeps the organization readable beside type and owner", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const owner = "Jordan Hale";
    const organization = "Community Org 15";
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({
        json: list({
          ...row,
          recordType: "foundation",
          assignedMissionaryName: owner,
          primaryOrganization: organization,
        }),
      }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });

    const table = page.getByRole("table");
    const identity = table.getByRole("button", { name: /^Quinn Reed/ });
    await expect(identity).toBeVisible({ timeout: 90_000 });
    await expect(identity.getByText("Foundation")).toBeVisible();
    await expectLabelFits(identity.getByTitle(owner));
    await expectLabelFits(identity.getByTitle(organization));
  });
});

for (const width of [375, 1024, 1920]) {
  test(`CRM shows the full unavailable owner at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await page.route("**/api/admin/crm/records?*", (route) =>
      route.fulfill({ json: list(row) }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });
    const owner = page.getByTitle(unavailable, { exact: true });
    await expect(owner).toBeVisible({ timeout: 90_000 });
    await expectOwnerLayoutAtWidth(page, width, owner);
    await expectLabelFits(owner);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
  });
}

test("the table and board describe what is shown when the owner key is absent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.route("**/api/admin/crm/records?*", (route) =>
    route.fulfill({ json: list({ ...row, ownerAssignmentId: null }) }),
  );
  await page.goto(crm.href, { waitUntil: "domcontentloaded" });
  const label = "No owner shown";
  const cell = page.getByRole("cell", { name: label, exact: true });
  await expect(cell).toBeVisible({ timeout: 90_000 });
  await expectLabelFits(cell.getByText(label, { exact: true }));

  await page
    .getByRole("button", { name: "Show CRM kanban board by status" })
    .click();
  const board = page.getByRole("region", { name: "CRM board" });
  await expectLabelFits(board.getByText(label, { exact: true }));
});

function property(dialog: Locator, label: string) {
  return dialog.getByText(label, { exact: true }).locator("..").locator("dd");
}

async function expectOwner(dialog: Locator, value: string) {
  await expect(property(dialog, ownerLabel)).toHaveText(value);
  await expect(property(dialog, "Assigned missionary")).toHaveCount(0);
}

async function openDonorDialogAndVerifyInitialState(
  page: Page,
  dialog: Locator,
  first: "grid" | "detail",
  name: string | null,
) {
  const url = new URL(crm);

  if (first === "detail") {
    url.searchParams.set("donor", row.id);
  }

  await page.goto(url.href, { waitUntil: "domcontentloaded" });

  if (first === "grid") {
    await page
      .getByRole("button", { name: row.displayName, exact: true })
      .click();
  }

  await dialog.getByRole("tab", { name: "Properties" }).click();
  await expectOwner(
    dialog,
    first === "grid" ? (name ?? unavailable) : "No owner shown",
  );

  if (first === "grid") {
    await expect(
      property(dialog, "Missionaries supported by gifts"),
    ).toContainText("Loading giving details");

    await expectLabelFits(property(dialog, ownerLabel));

    return;
  }

  await expect(dialog).toHaveAccessibleName(cleared.donor.name);
}

for (const first of ["grid", "detail"] as const) {
  for (const name of ["Priya Nair", null]) {
    test(`CRM drops a cleared ${name ? "named" : "unnamed"} owner with ${first} first`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1920, height: 1000 });
      let release!: () => void;

      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });

      await page.route("**/api/admin/crm/records?*", async (route) => {
        if (first === "detail") {
          await pending;
        }

        await route.fulfill({
          json: list({ ...row, assignedMissionaryName: name }),
        });
      });
      await page.route(`**/api/admin/crm/records/${row.id}`, async (route) => {
        if (first === "grid") {
          await pending;
        }

        await route.fulfill({ json: cleared });
      });
      const dialog = page.getByRole("dialog");

      try {
        await openDonorDialogAndVerifyInitialState(page, dialog, first, name);
      } finally {
        release();
      }

      await expect(dialog).toHaveAccessibleName(row.displayName);
      await expect(
        property(dialog, "Missionaries supported by gifts"),
      ).toHaveText("Gift Recipient");
      await expectOwner(dialog, "No owner shown");
    });
  }
}

test("CRM filters the timeline to messages by keyboard and on a phone (AL-561)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route("**/api/admin/crm/records?*", (route) =>
    route.fulfill({ json: list(row) }),
  );

  const entry = {
    occurredAt: later,
    description: null,
    amountCents: null,
    currencyCode: null,
    paymentStatus: null,
    source: "platform",
    visibility: "standard",
  } as const;

  await page.route(`**/api/admin/crm/records/${row.id}`, (route) =>
    route.fulfill({
      json: {
        ...cleared,
        timeline: [
          {
            ...entry,
            id: "communication:0",
            kind: "communication",
            title: "Receipt",
            description:
              "Email · Stopped by Core: The address is on the do-not-send list",
          },
          { ...entry, id: "activity:1", kind: "activity", title: "Called" },
        ],
      } satisfies CrmDonorDetailResponse,
    }),
  );

  const url = new URL(crm);
  url.searchParams.set("donor", row.id);
  await page.goto(url.href, { waitUntil: "domcontentloaded" });

  const timeline = page
    .getByRole("dialog")
    .getByRole("region", { name: "Timeline" });

  const all = timeline.getByRole("button", { name: "All", exact: true });
  const messages = timeline.getByRole("button", { name: "Communication" });

  await expect(timeline.getByRole("listitem")).toHaveCount(2, {
    timeout: 90_000,
  });
  await expect(all).toHaveAttribute("aria-pressed", "true");

  await all.focus();
  await page.keyboard.press("ArrowRight");
  await expect(messages).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(messages).toHaveAttribute("aria-pressed", "true");
  await expect(timeline.getByRole("listitem")).toHaveCount(1);
  await expect(timeline.getByRole("listitem")).toContainText("Receipt");

  expect(
    await timeline.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);

  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"] section:has([aria-label="Filter timeline"])')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
});
