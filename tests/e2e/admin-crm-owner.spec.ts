import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { emptyFacets, partyList } from "./helpers/crm-party-list";
import { adminBaseURL } from "./base-urls";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { demoTenantPath } from "./helpers/tenant-address";
import { expectTouchTarget } from "./helpers/touch";

import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";

const ownerLabel = "Owner (assigned missionary)";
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
    primaryOrganization: null,
    location: null,
    status: row.lifecycleStatus,
    kind: "person",
    orgType: null,
    detailsWithheld: false,
    hasLogin: false,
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
  await page.route("**/api/admin/crm/parties/facets*", (route) =>
    route.fulfill({ json: emptyFacets }),
  );
});

function list(record: CrmGridRow) {
  return partyList([record]);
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

  await page.route("**/api/admin/crm/parties?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("after");

    if (recovered) {
      cursors.push(cursor);
    }

    if (cursor === null) {
      return route.fulfill({
        json: { ...list(row), hasMore: true, nextCursor: "page2" },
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
  expect(cursors).toEqual(["page2"]);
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
    await page.route("**/api/admin/crm/parties?*", (route) =>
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
      await page.route("**/api/admin/crm/parties?*", (route) =>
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
    await page.route("**/api/admin/crm/parties?*", (route) =>
      route.fulfill({ json: list(row) }),
    );

    const {
      promise: scripts,
      resolve: releaseScripts,
    }: PromiseWithResolvers<void> = Promise.withResolvers();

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

  test("record actions stay reachable on phone cards without exposing donor totals", async ({
    page,
  }) => {
    await page.route("**/api/admin/crm/parties?*", (route) =>
      route.fulfill({ json: list(row) }),
    );
    await page.goto(crm.href, { waitUntil: "domcontentloaded" });

    const card = page.getByRole("listitem").filter({
      has: page.getByRole("button", { name: row.displayName, exact: true }),
    });

    await expect(card).toBeVisible();
    await expect(card.getByText("Active")).toBeVisible();
    await expect(card).not.toContainText("$147");
    await expect(card).not.toContainText("Owner");
    expect(
      await card.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await expectTouchTarget(
      page.getByRole("searchbox", { name: "Search CRM records" }),
    );

    for (const name of [
      "Refresh",
      "Export donor report",
      "Filters",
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
});

function property(dialog: Locator, label: string) {
  return dialog.getByText(label, { exact: true }).locator("..").locator("dd");
}

async function expectOwner(dialog: Locator, value: string) {
  await expect(property(dialog, ownerLabel)).toHaveText(value);
  await expect(property(dialog, "Assigned missionary")).toHaveCount(0);
}

test("a donor’s owner comes from detail even when giving names a recipient", async ({
  page,
}) => {
  await page.route("**/api/admin/crm/parties?*", (route) =>
    route.fulfill({ json: list(row) }),
  );
  await page.route(`**/api/admin/crm/records/${row.id}`, (route) =>
    route.fulfill({ json: cleared }),
  );
  await page.goto(crm.href, { waitUntil: "domcontentloaded" });
  await page
    .getByRole("button", { name: row.displayName, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: cleared.donor.name });
  await dialog.getByRole("tab", { name: "Properties" }).click();
  await expect(property(dialog, "Missionaries supported by gifts")).toHaveText(
    "Gift Recipient",
  );
  await expectOwner(dialog, "No owner shown");
  await expectLabelFits(property(dialog, ownerLabel));
});

test("CRM filters the timeline to messages by keyboard and on a phone (AL-561)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route("**/api/admin/crm/parties?*", (route) =>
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
