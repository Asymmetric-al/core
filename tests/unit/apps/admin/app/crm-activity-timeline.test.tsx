// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}

import { formatCurrency } from "@asym/lib/utils";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type { CrmRecord } from "../../../../../apps/admin/app/(app)/crm/types";
import type {
  CrmDonorDetailResponse,
  CrmGiftHistoryRow,
  CrmNamedViewsResponse,
  CrmTablePreferencesResponse,
  CrmTimelineEntry,
} from "@asym/database/types";

const DONOR_ID = "crm-amount-donor";
const DONATION_ID = "00000000-0000-4000-8000-000000001990";
const GIFT_DATE = "2026-10-01T12:00:00.000Z";
const FUND_NAME = "Timeline regression fund";

const contact: CrmRecord = {
  id: DONOR_ID,
  recordType: "person" as const,
  orgType: null,
  detailsWithheld: false,
  displayName: "Timeline Regression Donor",
  title: null,
  primaryOrganization: null,
  primaryContactLine: "timeline@example.invalid",
  location: null,
  lifecycleStatus: "active",
  lastGiftAt: GIFT_DATE,
  lifetimeGiving: 0,
  fundsGivenToSummary: null,
  lastTouchAt: null,
  nextTaskSummary: null,
  portalAccessLabel: "none",
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  avatarUrl: null,
  email: "timeline@example.invalid",
  phone: null,
  notesPreview: null,
  createdAt: GIFT_DATE,
  updatedAt: GIFT_DATE,
  activities: [],
};

// Literal HTTP response data, not values derived through production builders.
function giftRow(amountCents: number, currencyCode: string): CrmGiftHistoryRow {
  return {
    id: DONATION_ID,
    donationId: DONATION_ID,
    stagedGiftId: null,
    amountCents,
    currencyCode,
    giftDate: GIFT_DATE,
    paymentStatus: "completed",
    receiptStatus: "sent",
    crmPostStatus: "not_required",
    refundState: "none",
    correctionState: "none",
    twentyRecordId: null,
    fundId: "timeline-fund",
    fundName: FUND_NAME,
    missionaryId: null,
    missionaryName: null,
    inlineActions: { nextBestActionType: null, entries: [] },
    shared: {
      donationId: DONATION_ID,
      amountCents,
      currencyCode,
      giftDate: GIFT_DATE,
      donorId: DONOR_ID,
      donorName: "Timeline Regression Donor",
      designationSummary: {
        fundId: "timeline-fund",
        fundName: FUND_NAME,
        missionaryId: null,
        missionaryName: null,
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "sent",
      crmPostStatus: "not_required",
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "none",
      recurringLinkState: "none",
    },
  };
}

function donorDetail(
  amountCents: number | null,
  currencyCode: string | null = "USD",
): CrmDonorDetailResponse {
  return {
    donor: {
      id: DONOR_ID,
      name: "Timeline Regression Donor",
      title: null,
      email: "timeline@example.invalid",
      phone: null,
      primaryOrganization: null,
      location: null,
      status: "active",
      kind: "person",
      orgType: null,
      detailsWithheld: false,
      hasLogin: false,
      profileId: null,
      ownerAssignmentId: null,
      notesPreview: null,
      tags: [],
      avatarUrl: null,
      createdAt: GIFT_DATE,
      updatedAt: GIFT_DATE,
    },
    giftHistory:
      amountCents !== null && currencyCode !== null
        ? [giftRow(amountCents, currencyCode)]
        : [],
    giftHistoryTruncated: false,
    timelineActivityTruncated: false,
    timelineCommunicationTruncated: false,
    timeline: [
      {
        id: `gift:${DONATION_ID}`,
        kind: "gift",
        occurredAt: GIFT_DATE,
        title: "Gift received",
        description: "Matching native gift timeline entry",
        amountCents,
        currencyCode,
        paymentStatus: "completed",
        source: "platform",
        visibility: "standard",
      },
    ],
    duplicateWarnings: [],
    support: {
      lifetimeGivingCents: amountCents ?? 0,
      lastGiftAt: GIFT_DATE,
      activeRecurringCommitments: 0,
      lapsedCommitments: 0,
      atRiskCommitments: 0,
      byFund: [],
      byMissionary: [],
    },
    privacy: {
      roleGate: "staff",
      restrictedNotesVisible: false,
      missionaryContactDataExposed: false,
    },
    reconciliation: {
      crmWriteMode: "disabled",
      platformPaymentTruth: true,
    },
  };
}

const message = (
  id: number,
  change: Partial<CrmTimelineEntry> = {},
): CrmTimelineEntry => ({
  id: `communication:${id}`,
  kind: "communication",
  occurredAt: "2026-10-01T15:00:00.000Z",
  title: "Receipt",
  description: "Email · Delivered",
  amountCents: null,
  currencyCode: null,
  paymentStatus: null,
  source: "platform",
  visibility: "standard",
  ...change,
});

function detailWith(entries: CrmTimelineEntry[], truncated = false) {
  const detail = donorDetail(1234);
  detail.timeline = [...entries, ...detail.timeline];
  detail.timelineCommunicationTruncated = truncated;

  return detail;
}

let DetailDrawer: typeof import("../../../../../apps/admin/app/(app)/crm/detail-drawer").DetailDrawer;

let RecordDrawer: typeof import("../../../../../apps/admin/app/(app)/crm/detail-drawer").RecordDrawer;

const queryClients: QueryClient[] = [];
let unexpectedRequests: string[];

function installHttpBoundary(detail: CrmDonorDetailResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = input instanceof Request ? input.url : input;

      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");

      const url = new URL(requestUrl, "http://localhost");

      let payload:
        | CrmDonorDetailResponse
        | CrmTablePreferencesResponse
        | CrmNamedViewsResponse
        | undefined;

      if (method === "GET" && url.origin === "http://localhost") {
        if (url.pathname === `/api/admin/crm/records/${DONOR_ID}`) {
          payload = detail;
        } else if (url.pathname === "/api/admin/crm/table-preferences") {
          payload = {
            tableId: url.searchParams.get("tableId") ?? "",
            schemaVersion: 1,
            user: null,
            tenantDefault: null,
            canManageTenantDefaults: false,
          } satisfies CrmTablePreferencesResponse;
        } else if (url.pathname === "/api/admin/crm/table-preferences/views") {
          payload = {
            tableId: url.searchParams.get("tableId") ?? "",
            views: [],
          } satisfies CrmNamedViewsResponse;
        }
      }

      if (payload === undefined) {
        const request = `${method} ${url.origin}${url.pathname}`;
        unexpectedRequests.push(request);
        throw new Error(`Unexpected HTTP request: ${request}`);
      }

      return Response.json(payload, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

async function renderActivity(detail: CrmDonorDetailResponse) {
  installHttpBoundary(detail);

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });

  queryClients.push(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <DetailDrawer
        contact={contact}
        onClose={() => {}}
        onOpenGift={() => {}}
      />
    </QueryClientProvider>,
  );

  const dialog = await screen.findByRole("dialog", {
    name: "Timeline Regression Donor",
  });

  const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
  // Wait for the public loading state to finish, including empty responses.
  await within(activity).findByRole("group", { name: "Filter timeline" });

  return within(activity);
}

describe("CRM Activity timeline money display (#1990)", () => {
  beforeAll(async () => {
    ({ DetailDrawer, RecordDrawer } =
      await import("../../../../../apps/admin/app/(app)/crm/detail-drawer"));
  }, 120_000);

  beforeEach(() => {
    unexpectedRequests = [];
    // Browser platform shims only; application modules and hooks remain real.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      })),
    );
  });

  afterEach(() => {
    cleanup();

    for (const queryClient of queryClients.splice(0)) {
      queryClient.clear();
    }

    vi.unstubAllGlobals();
    // Query libraries can catch a rejected fetch; retain a fail-closed harness.
    assert.deepEqual(unexpectedRequests, []);
  });

  const usdExamples = [
    { amountCents: 0, display: "$0.00" },
    { amountCents: 1, display: "$0.01" },
    { amountCents: 1234, display: "$12.34" },
    { amountCents: 7500, display: "$75.00" },
  ];

  it.each(usdExamples)(
    "renders $amountCents native cents as +$display in Gift received activity",
    async ({ amountCents, display }) => {
      const activity = await renderActivity(donorDetail(amountCents));
      await activity.findByText("Gift received", { exact: true });
      expect(activity.getByText(`+${display}`, { exact: true })).toBeTruthy();
    },
  );

  it.each(usdExamples)(
    "keeps gift history at $display for $amountCents native cents",
    async ({ amountCents, display }) => {
      const activity = await renderActivity(donorDetail(amountCents));

      const gift = await activity.findByRole("button", {
        name: `Open gift detail for ${display} to ${FUND_NAME}`,
      });

      expect(within(gift).getByText(display, { exact: true })).toBeTruthy();
    },
  );

  it("does not show +$7,500.00 for the matching 7,500-cent gift", async () => {
    const activity = await renderActivity(donorDetail(7500));
    await activity.findByText("Matching native gift timeline entry", {
      exact: true,
    });
    expect(activity.queryByText("+$7,500.00", { exact: true })).toBeNull();
  });

  it("preserves EUR currency when rendering 1,234 native cents in activity", async () => {
    const activity = await renderActivity(donorDetail(1234, "EUR"));
    await expect(
      activity.findByText("+€12.34", { exact: true }),
    ).resolves.toBeTruthy();
  });

  it("preserves EUR currency in the matching gift history row", async () => {
    const activity = await renderActivity(donorDetail(1234, "EUR"));

    const gift = await activity.findByRole("button", {
      name: `Open gift detail for €12.34 to ${FUND_NAME}`,
    });

    expect(within(gift).getByText("€12.34", { exact: true })).toBeTruthy();
  });

  it("keeps the USD fallback for an activity without a currency code", async () => {
    const activity = await renderActivity(donorDetail(1234, null));
    await expect(
      activity.findByText("+$12.34", { exact: true }),
    ).resolves.toBeTruthy();
  });

  it("omits a missing amount from the timeline", async () => {
    const activity = await renderActivity(donorDetail(null));
    const timeline = activity.getByRole("region", { name: "Timeline" });
    await within(timeline).findByText("Matching native gift timeline entry", {
      exact: true,
    });
    expect(timeline.textContent).not.toMatch(/[€$]/);
  });

  it("says who wrote a note and marks a restricted one in words, as the notes list does", async () => {
    const note = (id: string, change: Partial<CrmTimelineEntry>) =>
      message(0, {
        id: `note:${id}`,
        kind: "note",
        occurredAt: GIFT_DATE,
        title: id,
        ...change,
      });

    const activity = await renderActivity(
      detailWith([
        note("Bequest", {
          authorName: "Adaeze Okonkwo",
          visibility: "restricted",
        }),
        note("Call", { authorName: "Name withheld" }),
        note("Before", { visibility: "restricted" }),
      ]),
    );

    const said = (title: string) => {
      const entry = activity.getByText(title, { exact: true }).closest("li");
      assert.isNotNull(entry);

      return {
        date: within(entry).getByText(/2026/).parentElement?.textContent,
        restricted: within(entry).queryAllByText("Restricted").length,
      };
    };

    const gift = said("Gift received");
    expect(gift.restricted).toBe(0);
    expect(said("Bequest")).toEqual({
      date: `Adaeze Okonkwo · ${gift.date}`,
      restricted: 1,
    });
    expect(said("Call")).toEqual({
      date: `Name withheld · ${gift.date}`,
      restricted: 0,
    });
    expect(said("Before")).toEqual({ date: gift.date, restricted: 1 });
  });

  it("says plainly when a record has no activity", async () => {
    const detail = donorDetail(null);
    detail.timeline = [];
    const activity = await renderActivity(detail);
    expect(
      activity.getByText("No activity recorded yet.", { exact: true }),
    ).toBeTruthy();
  });

  it("says when the timeline holds only the newest activities (FR-05, SD-07)", async () => {
    const note =
      "Shows the 50 most recent activities; older ones aren't listed.";

    const cut = donorDetail(1234);

    cut.timelineActivityTruncated = true;

    const timeline = (await renderActivity(cut)).getByRole("region", {
      name: "Timeline",
    });

    await within(timeline).findByText("Matching native gift timeline entry");
    expect(within(timeline).getByText(note)).toBeTruthy();

    cleanup();

    const whole = (await renderActivity(donorDetail(1234))).getByRole(
      "region",
      { name: "Timeline" },
    );

    await within(whole).findByText("Matching native gift timeline entry");
    expect(within(whole).queryByText(note)).toBeNull();
  });

  const EMPTY =
    "No messages to show. This list has receipts, corrections and some account email sent since Core began recording them.";

  const CUT = "Shows the 50 most recent messages; older ones aren't listed.";

  async function timelineOf(detail: CrmDonorDetailResponse) {
    const timeline = within(
      (await renderActivity(detail)).getByRole("region", { name: "Timeline" }),
    );

    const filter = within(
      await timeline.findByRole("group", { name: "Filter timeline" }),
    );

    return {
      timeline,
      all: filter.getByRole("button", { name: "All" }),
      communication: filter.getByRole("button", { name: "Communication" }),
      titles: () =>
        timeline
          .getAllByRole("listitem")
          .map((item) => item.querySelector("p")?.textContent),
    };
  }

  it("lists messages among gifts and notes, and alone under Communication (AL-561)", async () => {
    const { timeline, all, communication, titles } = await timelineOf(
      detailWith([
        message(0, { title: "Updated receipt" }),
        message(1, { kind: "activity", id: "activity:1", title: "Called" }),
        message(2, {
          title: "Account email",
          description: "Email · Bounced",
        }),
      ]),
    );

    expect(titles()).toEqual([
      "Updated receipt",
      "Called",
      "Account email",
      "Gift received",
    ]);
    expect(all.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(communication);

    expect(titles()).toEqual(["Updated receipt", "Account email"]);
    expect(timeline.getByText("Email · Bounced")).toBeTruthy();
    expect(communication.getAttribute("aria-pressed")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(communication);
    expect(communication.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(all);
    expect(titles()).toHaveLength(4);
  });

  it("shows a note written on the record with its title, its words and its day, whether the entry is served as a note or as other activity, and never under Communication", async () => {
    const { timeline, communication, titles } = await timelineOf(
      detailWith([
        message(0, {
          id: "note:11111111-1111-4111-8111-111111111111",
          kind: "note",
          visibility: "restricted",
          occurredAt: "2026-10-03T09:30:00.000Z",
          title: "Sealed matter",
          description: "Zanzibar bequest",
        }),
        message(1, {
          id: "activity:22222222-2222-4222-8222-222222222222",
          kind: "activity",
          visibility: "standard",
          occurredAt: "2026-10-02T09:30:00.000Z",
          title: "Harvest call",
          description: "Asked us to ring after the harvest",
        }),
        message(2, { title: "Updated receipt" }),
      ]),
    );

    expect(
      timeline
        .getAllByRole("listitem")
        .slice(0, 2)
        .map((item) => [
          item.querySelector("p")?.textContent,
          item.querySelector("time")?.textContent,
        ]),
    ).toEqual([
      ["Sealed matter", "Oct 3, 2026"],
      ["Harvest call", "Oct 2, 2026"],
    ]);
    expect(timeline.getByText("Zanzibar bequest")).toBeTruthy();
    expect(
      timeline.getByText("Asked us to ring after the harvest"),
    ).toBeTruthy();

    fireEvent.click(communication);

    expect(titles()).toEqual(["Updated receipt"]);
    expect(timeline.queryByText("Zanzibar bequest")).toBeNull();
    expect(
      timeline.queryByText("Asked us to ring after the harvest"),
    ).toBeNull();
  });

  const gift = (id: string, occurredAt: string): CrmTimelineEntry => ({
    ...message(0, { id: `gift:${id}`, kind: "gift", occurredAt }),
    title: `Gift ${id}`,
  });

  it.each([
    {
      zone: "Australia/Sydney",
      served: [
        gift("morning", "2026-12-25"),
        message(0, { occurredAt: "2026-12-24T22:01:00.000Z" }),
      ],
      shown: ["Receipt Dec 25, 2026", "Gift morning Dec 25, 2026"],
    },
    {
      zone: "America/New_York",
      served: [
        message(0, { occurredAt: "2026-12-25T01:00:00.000Z" }),
        gift("second", "2026-12-25"),
        gift("first", "2026-12-24"),
      ],
      shown: [
        "Gift second Dec 25, 2026",
        "Receipt Dec 24, 2026",
        "Gift first Dec 24, 2026",
      ],
    },
    {
      zone: "America/Chicago",
      served: [
        message(0, { occurredAt: "2026-12-25T01:00:00.000Z" }),
        gift("undated", ""),
        gift("dated", "2026-12-25"),
      ],
      shown: [
        "Gift dated Dec 25, 2026",
        "Receipt Dec 24, 2026",
        "Gift undated No gift date yet",
      ],
    },
  ])(
    "lists entries in the order of the dates it shows in $zone (AL-561)",
    async ({ zone, served, shown }) => {
      const before = process.env.TZ;
      process.env.TZ = zone;

      try {
        const detail = donorDetail(1234);
        detail.timeline = served;
        const { timeline } = await timelineOf(detail);

        expect(
          timeline
            .getAllByRole("listitem")
            .map((item) =>
              [...item.querySelectorAll("p:first-child, p + span")]
                .map((part) => part.textContent)
                .join(" "),
            ),
        ).toEqual(shown);
      } finally {
        if (before === undefined) {
          delete process.env.TZ;
        } else {
          process.env.TZ = before;
        }
      }
    },
  );

  it("moves through the filter by keyboard (AL-561)", async () => {
    const { all, communication, titles } = await timelineOf(
      detailWith([message(0)]),
    );

    expect(all.tabIndex).toBe(0);
    expect(communication.tabIndex).toBe(-1);

    all.focus();
    fireEvent.keyDown(all, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(communication));
    fireEvent.click(communication, { detail: 0 });
    expect(titles()).toEqual(["Receipt"]);
  });

  it("says what the message list holds when it has none to show (AL-561)", async () => {
    const { timeline, communication } = await timelineOf(donorDetail(1234));

    expect(timeline.queryByText(EMPTY)).toBeNull();
    fireEvent.click(communication);
    expect(timeline.getByText(EMPTY)).toBeTruthy();
    expect(timeline.queryByRole("list")).toBeNull();
  });

  it("says under both filters when only the newest messages are listed (AL-561)", async () => {
    const cut = detailWith(
      Array.from({ length: 50 }, (_, index) => message(index)),
      true,
    );

    cut.timelineActivityTruncated = true;
    const { timeline, communication, titles } = await timelineOf(cut);

    expect(titles()).toHaveLength(51);
    expect(timeline.getByText(CUT)).toBeTruthy();
    expect(timeline.getByText(/most recent activities/)).toBeTruthy();

    fireEvent.click(communication);
    expect(titles()).toHaveLength(50);
    expect(timeline.getByText(CUT)).toBeTruthy();
    expect(timeline.queryByText(/most recent activities/)).toBeNull();

    cleanup();

    const whole = await timelineOf(detailWith([message(0)]));
    expect(whole.timeline.queryByText(CUT)).toBeNull();
  });

  it("offers no filter while the messages are unread, and Retry when they can't be read (AL-561)", async () => {
    const drawer = (query: { isError: boolean; error: Error | null }) => (
      <QueryClientProvider client={new QueryClient()}>
        <RecordDrawer
          contact={{
            ...contact,
            activities: [
              {
                id: "cached",
                type: "note",
                title: "Cached note",
                date: GIFT_DATE,
              },
            ],
          }}
          createNoteMutation={{ isPending: false, mutateAsync: vi.fn() }}
          detailQuery={{ data: undefined, refetch, ...query }}
          onClose={() => {}}
          onOpenGift={() => {}}
        />
      </QueryClientProvider>
    );

    const refetch = vi.fn(async () => ({ isError: false }));
    const view = render(drawer({ isError: false, error: null }));
    await screen.findByText("Cached note");
    expect(screen.queryByRole("group", { name: "Filter timeline" })).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    view.rerender(drawer({ isError: true, error: new Error("boom") }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
    expect(screen.queryByRole("group", { name: "Filter timeline" })).toBeNull();
  });

  it("continues treating formatCurrency inputs as dollars", () => {
    expect(formatCurrency(1234.5)).toBe("$1,234.50");
  });
});
