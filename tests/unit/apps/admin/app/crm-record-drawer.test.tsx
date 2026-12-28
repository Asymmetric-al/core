// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}

import {
  CrmRecordsSource,
  CrmWorkspace,
} from "../../../../../apps/admin/app/(app)/crm/page-client";
import type { CrmSelection } from "../../../../../apps/admin/app/(app)/crm/page-client";
import { RecordDrawer } from "../../../../../apps/admin/app/(app)/crm/detail-drawer";
import {
  GiftHistorySource,
  GiftHistoryView,
} from "../../../../../apps/admin/app/(app)/crm/gift-history-section";
import type { GiftHistorySectionProps } from "../../../../../apps/admin/app/(app)/crm/gift-history-section";
import {
  buildCrmGiftHistoryRow,
  buildCrmPostedGiftHistoryRow,
} from "../../../../../packages/api/src/admin/crm/detail/gift-history";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { toast } from "sonner";
import type { CrmRecord } from "../../../../../apps/admin/app/(app)/crm/types";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { checkPattern } from "../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  afterEach,
  assert,
  beforeAll,
  onTestFinished,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// The app's own React Query instance, the one the drawer's hooks read.
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  CrmDonorDetailResponse,
  CrmGiftHistoryRow,
  CrmGiftHistoryViewSettings,
  CrmGridRow,
} from "@asym/database/types";
import type { ComponentType } from "react";

/** The drawer's record: a grid row plus its (incremental) activity list. */

type DrawerProps = {
  contact: CrmRecord;
  open?: boolean;
  onClosed?: () => void;
  onClose: () => void;
  onOpenGift: (donationId: string) => void;
};

/**
 * CRM record drawer: lifetime giving is integer cents, the drawer has one
 * close control, contact details are actionable, and controls that never
 * worked are gone.
 */

type WorkspaceInputs = React.ComponentProps<typeof CrmWorkspace>;

type DrawerInputs = React.ComponentProps<typeof RecordDrawer>;

const hooks = vi.hoisted(() => ({
  detail:
    vi.fn<
      (id: string | null) => WorkspaceInputs["detail"] & { isLoading: boolean }
    >(),
  grid: vi.fn<
    (
      options: Parameters<
        typeof import("@asym/database/hooks").useAdminCrmRecordsInfiniteGrid
      >[0],
    ) => WorkspaceInputs["records"]
  >(),
  createNote: vi.fn<(id: string) => DrawerInputs["createNoteMutation"]>(),
}));

class DrawerResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function mutation() {
  return {
    isPending: false,
    mutate: vi.fn<() => void>(),
    mutateAsync: vi.fn(),
  };
}

function Drawer(
  props: Omit<
    React.ComponentProps<typeof RecordDrawer>,
    "detailQuery" | "createNoteMutation"
  >,
) {
  return (
    <RecordDrawer
      {...props}
      detailQuery={hooks.detail(props.contact.id)}
      createNoteMutation={hooks.createNote(props.contact.id)}
    />
  );
}

function renderRecords(selection: CrmSelection) {
  return (
    <CrmWorkspace
      selection={selection}
      records={hooks.grid({
        initialColumnFilters: selection.initialUrlState.columnFilters,
        initialSorting: selection.initialUrlState.sorting,
      })}
      detail={hooks.detail(selection.selectedDonorId)}
      Drawer={Drawer}
    />
  );
}

function renderHistory(props: GiftHistorySectionProps) {
  return (
    <GiftHistoryView
      {...props}
      settings={{
        tablePreferencesQuery: { data: undefined },
        savePinMutation: mutation(),
        saveViewSettingsMutation: mutation(),
        saveTenantDefaultMutation: mutation(),
        namedViewsQuery: { data: undefined },
        createViewMutation: mutation(),
        updateViewMutation: mutation(),
        deleteViewMutation: mutation(),
      }}
    />
  );
}

let unexpectedRequest = false;

const fetchMock = vi.fn(async () => {
  unexpectedRequest = true;
  throw new Error("Unexpected CRM drawer request");
});

beforeEach(() => {
  unexpectedRequest = false;
  getQueryClient().setQueryData(["admin-crm-tag-options"], []);
  vi.stubGlobal("fetch", fetchMock);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    getQueryClient().clear();

    if (unexpectedRequest) {
      throw new Error("Unexpected CRM drawer request");
    }
  });
});

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

function render(ui: React.ReactElement) {
  return renderBase(ui, {
    wrapper: ({ children }) => (
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/crm">
          <SearchParamsContext.Provider value={params}>
            <CrmRecordsSource value={renderRecords}>
              <GiftHistorySource value={renderHistory}>
                {children}
              </GiftHistorySource>
            </CrmRecordsSource>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    ),
  });
}

const contact = {
  id: "donor-theodore",
  recordType: "individual",
  displayName: "Theodore Lindqvist",
  title: "High school chemistry teacher",
  primaryOrganization: null,
  primaryContactLine: "theodore@example.org",
  location: "Minneapolis, MN",
  lifecycleStatus: "active",
  lastGiftAt: "2026-10-31T09:13:00.000Z",
  lifetimeGiving: 241_000,
  fundsGivenToSummary: null,
  lastTouchAt: null,
  nextTaskSummary: null,
  portalAccessLabel: "linked",
  linkedAuthUserId: "user-1",
  tags: ["monthly-donor"],
  assignedMissionaryName: "Priya Nair",
  avatarUrl: null,
  email: "theodore@example.org",
  phone: "(612) 555-0137",
  notesPreview: null,
  createdAt: "2017-10-29T14:20:00.000Z",
  updatedAt: "2026-10-31T16:07:00.000Z",
  activities: [],
} satisfies CrmRecord;

const ownerLabel = "Owner (assigned missionary)";
const params = new URLSearchParams({ donor: contact.id });

function fullGiftRow(id: string, giftDate: string): CrmGiftHistoryRow {
  return {
    id,
    donationId: id,
    stagedGiftId: null,
    amountCents: 50_000,
    currencyCode: "USD",
    giftDate,
    paymentStatus: "completed",
    receiptStatus: "sent",
    crmPostStatus: "posted",
    refundState: "none",
    correctionState: "none",
    twentyRecordId: null,
    fundId: "fund-water",
    fundName: "Clean Water Initiative",
    missionaryId: null,
    missionaryName: null,
    inlineActions: { nextBestActionType: null, entries: [] },
    shared: {
      donationId: id,
      amountCents: 50_000,
      currencyCode: "USD",
      giftDate,
      donorId: contact.id,
      donorName: "Theodore Lindqvist",
      designationSummary: {
        fundId: "fund-water",
        fundName: "Clean Water Initiative",
        missionaryId: null,
        missionaryName: null,
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "sent",
      crmPostStatus: "posted",
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "none",
      recurringLinkState: "none",
    },
  };
}

function detailWith(
  overrides: Partial<CrmDonorDetailResponse> = {},
): CrmDonorDetailResponse {
  return {
    donor: {
      id: contact.id,
      name: "Theodore Lindqvist",
      title: contact.title,
      email: contact.email,
      phone: contact.phone,
      organization: null,
      location: contact.location,
      status: "active",
      type: "individual",
      profileId: "user-1",
      ownerAssignmentId: null,
      notesPreview: null,
      tags: contact.tags,
      avatarUrl: null,
      createdAt: contact.createdAt,
      updatedAt: contact.updatedAt,
    },
    giftHistory: [],
    giftHistoryTruncated: false,
    timelineActivityTruncated: false,
    timelineCommunicationTruncated: false,
    timeline: [],
    duplicateWarnings: [],
    support: {
      lifetimeGivingCents: 241_000,
      lastGiftAt: contact.lastGiftAt,
      activeRecurringCommitments: 1,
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
    reconciliation: { crmWriteMode: "disabled", platformPaymentTruth: true },
    ...overrides,
  };
}

function query(data: CrmDonorDetailResponse | undefined) {
  return {
    data,
    dataUpdatedAt: 0,
    error: null,
    isError: false,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({ data, isError: false }),
  };
}

let DetailDrawer: ComponentType<DrawerProps>;

function renderDrawer() {
  render(
    <QueryProvider>
      <DetailDrawer
        contact={contact}
        onClose={vi.fn<() => void>()}
        onOpenGift={vi.fn<() => void>()}
      />
    </QueryProvider>,
  );

  return screen.getByRole("dialog", {
    name: "Theodore Lindqvist",
  });
}

describe("CRM record drawer", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
    DetailDrawer = Drawer;
  }, 120_000);

  beforeEach(() => {
    hooks.detail.mockReturnValue(query(detailWith()));
    hooks.createNote.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn().mockResolvedValue({}),
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((media: string) => ({
        matches: false,
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    globalThis.ResizeObserver = DrawerResizeObserver;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("formats lifetime giving from integer cents before detail loads", () => {
    hooks.detail.mockReturnValue(query(undefined));
    const dialog = renderDrawer();
    expect(within(dialog).getByText("$2,410.00")).toBeTruthy();
    expect(within(dialog).queryByText("$241,000.00")).toBeNull();
  });

  it("formats the detail support total from integer cents", async () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          support: {
            ...detailWith().support,
            lifetimeGivingCents: 315_050,
          },
        }),
      ),
    );
    const dialog = renderDrawer();
    // The summary stat prefers the detail total over the grid row's.
    expect(within(dialog).getByText("$3,150.50")).toBeTruthy();
    expect(within(dialog).queryByText("$315,050.00")).toBeNull();
  });

  it("names the record's section tabs and keeps the tabs pattern", async () => {
    const dialog = renderDrawer();

    const list = within(dialog).getByRole("tablist", {
      name: "CRM record sections",
    });

    // The sheet lands focus on its close button after it opens; checking
    // before that would race it.
    const close = within(dialog).getByRole("button", {
      name: "Close CRM record details",
    });

    await waitFor(() => expect(document.activeElement).toBe(close));
    await act(async () => {
      const tabs = list.closest('[data-slot="tabs"]');
      assert.isNotNull(tabs);
      await checkPattern(tabs, "tabs");
    });
  });

  function renderProperties() {
    const dialog = renderDrawer();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Properties" }));

    return within(dialog).findByRole("tabpanel", { name: "Properties" });
  }

  it("leads Properties support status with commitments, not the repeated total", async () => {
    const properties = await renderProperties();
    expect(
      within(properties).getByText("Commitments visible to you")
        .nextElementSibling?.textContent,
    ).toBe("1 active");
    expect(
      within(properties).getByText("Privacy").nextElementSibling?.textContent,
    ).toBe("Missionary users do not receive restricted donor contact data.");
    // Lifetime giving already sits in the summary above the tabs.
    expect(within(properties).queryByText("$2,410.00")).toBeNull();
    expect(
      within(properties)
        .getByRole("link", { name: "theodore@example.org" })
        .getAttribute("href"),
    ).toBe("mailto:theodore@example.org");
    expect(
      within(properties)
        .getByRole("link", { name: "(612) 555-0137" })
        .getAttribute("href"),
    ).toBe("tel:(612) 555-0137");
  });

  it.each([
    { active: 0, atRisk: 0, lapsed: 0, summary: "None active" },
    { active: 0, atRisk: 0, lapsed: 1, summary: "None active" },
    {
      active: 3,
      atRisk: 1,
      lapsed: 2,
      summary: "3 active, including 1 at risk",
    },
  ])(
    "scopes commitments to the viewer with $active active and $lapsed lapsed or cancelled",
    async ({ active, atRisk, lapsed, summary }) => {
      const detail = detailWith();
      hooks.detail.mockReturnValue(
        query({
          ...detail,
          support: {
            ...detail.support,
            activeRecurringCommitments: active,
            atRiskCommitments: atRisk,
            lapsedCommitments: lapsed,
          },
        }),
      );
      const properties = await renderProperties();

      const commitments = within(properties).getByText(
        "Commitments visible to you",
      ).nextElementSibling;

      assert.instanceOf(commitments, HTMLElement);
      expect(within(commitments).getByText(summary)).toBeTruthy();
      expect(
        within(commitments).queryByText(/lapsed/)?.textContent ?? null,
      ).toBe(lapsed ? `${lapsed} lapsed or cancelled` : null);
    },
  );

  it.each([
    { failed: false, status: "Loading support details…" },
    { failed: true, status: "Support details unavailable" },
  ])(
    "keeps contact privacy accurate during $status",
    async ({ failed, status }) => {
      hooks.detail.mockReturnValue({
        ...query(undefined),
        isLoading: !failed,
        isError: failed,
        error: failed ? new Error("Temporary failure") : null,
      });
      const properties = await renderProperties();
      expect(
        within(properties).getByText("Privacy").nextElementSibling?.textContent,
      ).toBe("Missionary users do not receive restricted donor contact data.");
      expect(
        within(properties).getByText("Commitments visible to you")
          .nextElementSibling?.textContent,
      ).toBe(status);
    },
  );

  it("lists the missionaries this donor's gifts supported, apart from the assigned one", async () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          support: {
            ...detailWith().support,
            byMissionary: [
              {
                missionaryId: "m-1",
                missionaryName: "Ruth Okafor",
                amountCents: 5000,
              },
              {
                missionaryId: null,
                missionaryName: "Unassigned missionary",
                amountCents: 900,
              },
              {
                missionaryId: "m-2",
                missionaryName: "Samuel Ito",
                amountCents: 20_000,
              },
            ],
          },
        }),
      ),
    );
    const dialog = renderDrawer();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Properties" }));

    const properties = await within(dialog).findByRole("tabpanel", {
      name: "Properties",
    });

    const term = within(properties).getByText(
      "Missionaries supported by gifts",
    );

    const value = term.nextElementSibling;
    assert.instanceOf(value, HTMLElement);
    // Most support first; the unassigned bucket is not a missionary.
    expect(
      within(value)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Samuel Ito", "Ruth Okafor"]);
    expect(
      within(dialog).getByText(ownerLabel).nextElementSibling?.textContent,
    ).toBe("Priya Nair");
  });

  it("says when no gift has gone to a missionary, and names supported missionaries from all giving even when the gift list is cut", async () => {
    hooks.detail.mockReturnValue(query(detailWith()));
    const dialog = renderDrawer();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Properties" }));

    const properties = await within(dialog).findByRole("tabpanel", {
      name: "Properties",
    });

    expect(
      within(properties).getByText("No gifts to a missionary yet"),
    ).toBeTruthy();
    cleanup();

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          giftHistoryTruncated: true,
          support: {
            ...detailWith().support,
            byMissionary: [
              {
                missionaryId: "m-1",
                missionaryName: "Ruth Okafor",
                amountCents: 5000,
              },
            ],
          },
        }),
      ),
    );
    const truncated = renderDrawer();
    fireEvent.click(within(truncated).getByRole("tab", { name: "Properties" }));
    await expect(
      within(
        await within(truncated).findByRole("tabpanel", { name: "Properties" }),
      ).findByText("Ruth Okafor"),
    ).resolves.toBeTruthy();
    expect(
      within(truncated).queryByText("From the most recent 100 gifts"),
    ).toBeNull();
  });

  it.each([
    ["a worker", 9000, 4000, "Ruth Okafor"],
    ["a fund", 4000, 9000, "Clean Water"],
  ])(
    "names %s when most of the money went there, and never the lack of a fund",
    (_kind, toWorker, toFund, name) => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            support: {
              ...detailWith().support,
              byFund: [
                { fundId: null, fundName: "No fund", amountCents: 100 },
                { fundId: "f-1", fundName: "Clean Water", amountCents: toFund },
              ],
              byMissionary: [
                {
                  missionaryId: null,
                  missionaryName: "No missionary",
                  amountCents: 99_000,
                },
                {
                  missionaryId: "m-1",
                  missionaryName: "Ruth Okafor",
                  amountCents: toWorker,
                },
              ],
            },
          }),
        ),
      );

      const label = within(renderDrawer()).getByText("Gives most to");

      expect(label.nextElementSibling?.textContent).toBe(name);
    },
  );

  it.each([
    { unassigned: 10_000, total: "$120.00" },
    { unassigned: 2000, total: "$40.00" },
  ])(
    "keeps notes and the full $total without naming a recipient when unassigned giving leads or ties",
    ({ unassigned, total }) => {
      const detail = detailWith();
      const notesPreview = "Prefers a call after major gifts.";
      hooks.detail.mockReturnValue(
        query({
          ...detail,
          donor: { ...detail.donor, notesPreview },
          support: {
            ...detail.support,
            lifetimeGivingCents: unassigned + 2000,
            byFund: [
              { fundId: "f-1", fundName: "Clean Water", amountCents: 2000 },
              { fundId: null, fundName: "No fund", amountCents: unassigned },
            ],
          },
        }),
      );

      const dialog = renderDrawer();

      const highlights = within(dialog).getByRole("region", {
        name: "Highlights",
      });

      expect(within(dialog).getByText(total)).toBeTruthy();
      expect(within(highlights).getByText(notesPreview)).toBeTruthy();
      expect(within(highlights).queryByText("Gives most to")).toBeNull();
    },
  );

  it.each([
    {
      label: "a missionary-only legacy gift",
      byFund: [{ fundId: null, fundName: "No fund", amountCents: 10_000 }],
      lifetimeGivingCents: 10_000,
    },
    {
      label: "a missionary-only legacy gift alongside a smaller fund gift",
      byFund: [
        { fundId: "f-1", fundName: "Clean Water", amountCents: 6000 },
        { fundId: null, fundName: "No fund", amountCents: 10_000 },
      ],
      lifetimeGivingCents: 16_000,
    },
  ])(
    "keeps the missionary highlight for $label",
    ({ byFund, lifetimeGivingCents }) => {
      const detail = detailWith();
      hooks.detail.mockReturnValue(
        query({
          ...detail,
          support: {
            ...detail.support,
            lifetimeGivingCents,
            byFund,
            byMissionary: [
              {
                missionaryId: "m-1",
                missionaryName: "Maya",
                amountCents: 10_000,
              },
            ],
          },
        }),
      );

      const label = within(renderDrawer()).getByText("Gives most to");

      expect(label.nextElementSibling?.textContent).toBe("Maya");
    },
  );

  it("withholds the highlight when unassigned giving still exceeds a missionary legacy gift", () => {
    const detail = detailWith();
    hooks.detail.mockReturnValue(
      query({
        ...detail,
        support: {
          ...detail.support,
          lifetimeGivingCents: 12_000,
          byFund: [{ fundId: null, fundName: "No fund", amountCents: 12_000 }],
          byMissionary: [
            {
              missionaryId: "m-1",
              missionaryName: "Maya",
              amountCents: 2000,
            },
          ],
        },
      }),
    );

    expect(within(renderDrawer()).queryByText("Gives most to")).toBeNull();
  });

  it("says how much lifetime giving comes from outside the gift list", () => {
    const listedGift = (
      id: string,
      amountCents: number,
      paymentStatus: CrmGiftHistoryRow["shared"]["paymentStatus"],
      refundedAmountCents = 0,
    ): CrmGiftHistoryRow => {
      const base = fullGiftRow(id, "2026-10-25T10:31:00.000Z");
      const refundState = refundedAmountCents > 0 ? "partial_refund" : "none";

      return {
        ...base,
        amountCents,
        paymentStatus,
        refundState,
        crmPostStatus: null,
        shared: {
          ...base.shared,
          amountCents,
          paymentStatus,
          refundState,
          refundedAmountCents,
          crmPostStatus: null,
        },
      };
    };

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          // $2,410.00 lifetime; the list holds $1,000.00 settled after a
          // $100.00 refund, plus a pending gift that does not count.
          giftHistory: [
            listedGift("g-1", 80_000, "completed"),
            listedGift("g-2", 30_000, "completed", 10_000),
            listedGift("g-3", 50_000, "pending"),
          ],
          support: { ...detailWith().support, unlistedGivingCents: 141_000 },
        }),
      ),
    );
    const dialog = renderDrawer();
    const stat = within(dialog).getByText("Lifetime giving").parentElement;
    assert.isNotNull(stat);
    expect(stat.textContent).toContain(
      "Includes $1,410.00 not in the gift list",
    );
  });

  it("takes the amount outside the gift list from the server, whatever the listed gifts add up to (G3-12)", () => {
    const imported: CrmGiftHistoryRow = {
      ...fullGiftRow("posted-import", "2024-03-15"),
      amountCents: 10_000,
      receiptStatus: "not_sent",
      crmPostStatus: null,
      postedOnly: true,
      recordedOutsideAsym: true,
      inlineActions: { nextBestActionType: null, entries: [] },
    };

    imported.shared = {
      ...imported.shared,
      amountCents: 10_000,
      amountNetOfRefunds: true,
      receiptStatus: "not_sent",
      receiptSuppressed: true,
      crmPostStatus: null,
    };

    const awaitingReview: CrmGiftHistoryRow = {
      ...fullGiftRow("in-review", "2026-12-01"),
      amountCents: 1000,
      stagedGiftId: "staged-in-review",
      receiptStatus: "pending",
      crmPostStatus: null,
    };

    awaitingReview.shared = {
      ...awaitingReview.shared,
      amountCents: 1000,
      receiptStatus: "pending",
      crmPostStatus: null,
    };

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          giftHistory: [awaitingReview, imported],
          giftHistoryTruncated: true,
          support: {
            ...detailWith().support,
            lifetimeGivingCents: 12_000,
            unlistedGivingCents: 2000,
          },
        }),
      ),
    );

    const dialog = renderDrawer();
    const stat = within(dialog).getByText("Lifetime giving").parentElement;
    assert.isNotNull(stat);
    expect(stat.textContent).toContain("$120.00");
    expect(stat.textContent).toContain("Includes $20.00 not in the gift list");
    cleanup();

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          giftHistory: [awaitingReview, imported],
          support: {
            ...detailWith().support,
            lifetimeGivingCents: 10_000,
            unlistedGivingCents: 0,
          },
        }),
      ),
    );

    const again = renderDrawer();
    const quiet = within(again).getByText("Lifetime giving").parentElement;
    assert.isNotNull(quiet);
    expect(quiet.textContent).not.toContain("Includes");
  });

  it("lists a person's imported gifts instead of reading 'No gifts recorded yet'", () => {
    const imported: CrmGiftHistoryRow = {
      ...fullGiftRow("posted-import", "2023-06-01"),
      amountCents: 100_000,
      receiptStatus: "not_sent",
      crmPostStatus: null,
      postedOnly: true,
      recordedOutsideAsym: true,
    };

    imported.shared = {
      ...imported.shared,
      amountCents: 100_000,
      amountNetOfRefunds: true,
      receiptStatus: "not_sent",
      receiptSuppressed: true,
      crmPostStatus: null,
    };

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          giftHistory: [imported],
          support: { ...detailWith().support, lifetimeGivingCents: 100_000 },
        }),
      ),
    );

    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
    expect(within(activity).queryByText("No gifts recorded yet")).toBeNull();
    const [row] = within(activity).getAllByRole("listitem");
    assert.isDefined(row);
    expect(row.textContent).toContain("$1,000.00");
    expect(row.textContent).toContain("Recorded outside Asym");
  });

  describe("giving in more than one currency", () => {
    type Giving = NonNullable<
      CrmDonorDetailResponse["support"]["givingByCurrency"]
    >;

    const inTwoCurrencies: Giving = ["USD", "CAD"].map((currencyCode) => ({
      currencyCode,
      lifetimeCents: 9000,
      unlistedCents: 0,
    }));

    it.each([
      ["ranks no recipient above another", 9000, null],
      ["still names the only one", 0, "Ruth Okafor"],
    ])("%s", (_rule, toFund, name) => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            support: {
              ...detailWith().support,
              givingByCurrency: inTwoCurrencies,
              byFund: [
                { fundId: "f-1", fundName: "Clean Water", amountCents: toFund },
              ],
              byMissionary: [
                {
                  missionaryId: "m-1",
                  missionaryName: "Ruth Okafor",
                  amountCents: 10_000,
                },
              ],
            },
          }),
        ),
      );

      const label = within(renderDrawer()).queryByText("Gives most to");

      expect(label?.nextElementSibling?.textContent ?? null).toBe(name);
    });

    function lifetimeStat(givingByCurrency: Giving) {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            support: {
              ...detailWith().support,
              lifetimeGivingCents: givingByCurrency.reduce(
                (total, row) => total + row.lifetimeCents,
                0,
              ),
              unlistedGivingCents: 0,
              givingByCurrency,
            },
          }),
        ),
      );
      const label = within(renderDrawer()).getByText("Lifetime giving");
      const [value, note] = label.parentElement?.querySelectorAll("dd") ?? [];
      assert.isDefined(value);

      return {
        lines: [...value.children].map((line) => line.textContent),
        value: value.textContent,
        note: note?.textContent ?? null,
      };
    }

    const cad = {
      currencyCode: "CAD",
      lifetimeCents: 539_000,
      unlistedCents: 530_000,
    };

    const usd = {
      currencyCode: "USD",
      lifetimeCents: 250_000,
      unlistedCents: 125_000,
    };

    it("shows one figure for each currency and names what the gift list leaves out in each", () => {
      expect(lifetimeStat([cad, usd])).toEqual({
        lines: ["CA$5,390.00", "$2,500.00"],
        value: "CA$5,390.00$2,500.00",
        note: "Includes CA$5,300.00 and $1,250.00 not in the gift list",
      });
    });

    it("shows a single currency under its own sign", () => {
      expect(lifetimeStat([{ ...cad, unlistedCents: 0 }])).toMatchObject({
        value: "CA$5,390.00",
        note: null,
      });
    });

    it("does not call money of an unknown currency dollars", () => {
      expect(
        lifetimeStat([
          { ...usd, unlistedCents: 0 },
          { currencyCode: null, lifetimeCents: 500, unlistedCents: 500 },
        ]),
      ).toEqual({
        lines: ["$2,500.00", "¤5.00"],
        value: "$2,500.00¤5.00",
        note: "Includes ¤5.00 not in the gift list",
      });
    });

    it("shows $0.00 when no gift counts", () => {
      expect(lifetimeStat([])).toMatchObject({ value: "$0.00", note: null });
    });
  });

  it("shows no last gift when the record has none, whatever date the list row carries", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({ support: { ...detailWith().support, lastGiftAt: null } }),
      ),
    );
    const label = within(renderDrawer()).getByText("Last gift");

    expect(contact.lastGiftAt).toBeTruthy();
    expect(label.parentElement?.querySelector("dd")?.textContent).toBe(
      "—Not set",
    );
  });

  it.each(["America/Los_Angeles", "Asia/Bangkok"])(
    "shows the day of the last gift in %s, from the list row and from the loaded record (FR-173)",
    (timeZone) => {
      vi.stubEnv("TZ", timeZone);
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });

      const lastGift = () =>
        within(screen.getByRole("dialog", { name: "Theodore Lindqvist" }))
          .getByText("Last gift")
          .parentElement?.querySelector("dd")?.textContent;

      const drawer = () => (
        <DetailDrawer
          contact={{ ...contact, lastGiftAt: "2026-10-01T00:00:00.000Z" }}
          onClose={vi.fn<() => void>()}
          onOpenGift={vi.fn<() => void>()}
        />
      );

      hooks.detail.mockReturnValue(query(undefined));
      const view = render(<QueryProvider>{drawer()}</QueryProvider>);
      expect(lastGift()).toBe("Oct 1, 2026");

      hooks.detail.mockReturnValue(
        query(
          detailWith({
            support: {
              ...detailWith().support,
              lastGiftAt: "2026-11-01T00:00:00.000Z",
            },
          }),
        ),
      );
      view.rerender(<QueryProvider>{drawer()}</QueryProvider>);
      expect(lastGift()).toBe("Nov 1, 2026");
    },
  );

  it("adds no lifetime note when the gift list accounts for it all", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          support: { ...detailWith().support, lifetimeGivingCents: 0 },
        }),
      ),
    );
    const dialog = renderDrawer();
    const stat = within(dialog).getByText("Lifetime giving").parentElement;
    assert.isNotNull(stat);
    expect(stat.textContent).not.toContain("Includes");
  });

  it("does not report a bogus outside-list lifetime note when a posted gift amount is already net of refunds", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          support: { ...detailWith().support, lifetimeGivingCents: 6500 },
          giftHistory: [
            {
              id: "posted-1",
              donationId: "posted-1",
              stagedGiftId: "staged-1",
              amountCents: 6500,
              currencyCode: "USD",
              giftDate: "2026-10-25T10:31:00.000Z",
              paymentStatus: "completed",
              receiptStatus: "sent",
              crmPostStatus: "posted",
              refundState: "partial_refund",
              correctionState: "none",
              twentyRecordId: null,
              fundId: "fund-clean-water",
              fundName: "Clean Water Initiative",
              missionaryId: null,
              missionaryName: null,
              shared: {
                donationId: "posted-1",
                amountCents: 6500,
                amountNetOfRefunds: true,
                currencyCode: "USD",
                giftDate: "2026-10-25T10:31:00.000Z",
                donorId: contact.id,
                donorName: "Theodore Lindqvist",
                designationSummary: {
                  fundId: "fund-clean-water",
                  fundName: "Clean Water Initiative",
                  missionaryId: null,
                  missionaryName: null,
                  lineCount: 1,
                },
                receiptStatus: "sent",
                crmPostStatus: "posted",
                paymentStatus: "completed",
                refundState: "partial_refund",
                refundedAmountCents: 1500,
                correctionState: "none",
                recurringLinkState: "none",
              },
              inlineActions: { nextBestActionType: null, entries: [] },
            },
          ],
        }),
      ),
    );
    const dialog = renderDrawer();
    const stat = within(dialog).getByText("Lifetime giving").parentElement;
    assert.isNotNull(stat);
    expect(stat.textContent).not.toContain("Includes");
  });

  describe("giving by year", () => {
    const settledGift = (
      id: string,
      amountCents: number,
      giftDate: string,
    ): CrmGiftHistoryRow => {
      const base = fullGiftRow(id, giftDate);

      return {
        ...base,
        amountCents,
        crmPostStatus: null,
        shared: { ...base.shared, amountCents, crmPostStatus: null },
      };
    };

    const thisYear = new Date().getFullYear();

    it("summarises settled giving per year in a table assistive technology reads", () => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            giftHistory: [
              settledGift("g-1", 100_000, `${thisYear}-03-01`),
              settledGift("g-2", 50_000, `${thisYear - 2}-04-09`),
            ],
          }),
        ),
      );
      const dialog = renderDrawer();

      const section = within(dialog).getByRole("region", {
        name: "Giving by year",
      });

      const table = within(section).getByRole("table");
      const rows = within(table).getAllByRole("row").slice(1);
      expect(rows.map((row) => row.textContent)).toEqual([
        `${thisYear - 2}$500.001 gift`,
        `${thisYear - 1}$0.000 gifts`,
        `${thisYear} (so far)$1,000.001 gift`,
      ]);
      expect(section.textContent).toContain("Settled gifts, after refunds");
      expect(section.textContent).not.toContain("may be incomplete");
    });

    it("leads Activity with the gift list staff act on, then the chart, the note box and the timeline", () => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            giftHistory: [
              settledGift("g-1", 100_000, `${thisYear}-03-01`),
              settledGift("g-2", 50_000, `${thisYear - 2}-04-09`),
            ],
            timeline: [
              {
                id: "t-1",
                kind: "note",
                title: "Called about year-end",
                description: null,
                occurredAt: `${thisYear}-03-02T12:00:00.000Z`,
                amountCents: null,
                currencyCode: null,
                paymentStatus: null,
                source: "platform",
                visibility: "standard",
              },
            ],
          }),
        ),
      );
      const dialog = renderDrawer();

      const order = [
        within(dialog).getByRole("region", { name: "Gift history" }),
        within(dialog).getByRole("region", { name: "Giving by year" }),
        within(dialog).getByLabelText("Add a note"),
        within(dialog).getByRole("region", { name: "Timeline" }),
      ];

      for (let index = 1; index < order.length; index += 1) {
        const order1 = order[index - 1];
        assert.isDefined(order1);
        const following = order[index];
        assert.isDefined(following);
        expect(
          order1.compareDocumentPosition(following) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    });

    it("says when the capped gift list may leave early years incomplete", () => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            giftHistoryTruncated: true,
            giftHistory: [
              settledGift("g-1", 100_000, `${thisYear}-03-01`),
              settledGift("g-2", 50_000, `${thisYear - 1}-04-09`),
            ],
          }),
        ),
      );

      const section = within(renderDrawer()).getByRole("region", {
        name: "Giving by year",
      });

      expect(section.textContent).toContain(
        `Counts the 100 most recent gifts only, so ${thisYear - 1} may be incomplete.`,
      );
    });

    it("shows no chart without two years to compare", () => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            giftHistory: [settledGift("g-1", 100_000, `${thisYear}-03-01`)],
          }),
        ),
      );
      const dialog = renderDrawer();
      expect(
        within(dialog).queryByRole("region", { name: "Giving by year" }),
      ).toBeNull();
    });

    it("waits for the detail read instead of charting nothing", () => {
      hooks.detail.mockReturnValue({ ...query(undefined), isLoading: true });
      const dialog = renderDrawer();
      expect(within(dialog).getByText("Loading giving by year…")).toBeTruthy();
    });
  });

  it("dims itself while a confirmation opens over it", () => {
    // A nested dialog (e.g. Resend receipt) renders no backdrop of its own,
    // so the drawer opts into the shared sheet's nested-dialog scrim.
    const dialog = renderDrawer();
    expect(
      dialog.querySelector('[data-slot="sheet-nested-dialog-scrim"]'),
    ).toBeTruthy();
    expect(dialog.querySelector('[data-slot="crm-drawer-scrim"]')).toBeNull();
  });

  it("closes through the sheet and reports when it has finished closing", async () => {
    const onClosed = vi.fn();
    const props = { contact, onClose: vi.fn(), onOpenGift: vi.fn(), onClosed };

    const { rerender } = render(
      <QueryProvider>
        <DetailDrawer {...props} open />
      </QueryProvider>,
    );

    expect(
      screen.getByRole("dialog", { name: "Theodore Lindqvist" }),
    ).toBeTruthy();
    expect(onClosed).not.toHaveBeenCalled();

    rerender(
      <QueryProvider>
        <DetailDrawer {...props} open={false} />
      </QueryProvider>,
    );
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
  });

  it("has exactly one close control", () => {
    const dialog = renderDrawer();
    expect(
      within(dialog)
        .getAllByRole("button", { name: /close/i })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Close CRM record details"]);
  });

  it("does not submit an empty or whitespace-only note", async () => {
    const mutateAsync = vi.fn();
    hooks.createNote.mockReturnValue({ isPending: false, mutateAsync });
    const dialog = renderDrawer();
    const note = within(dialog).getByLabelText("Add a note");
    const save = within(dialog).getByRole("button", { name: "Save note" });
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.change(note, { target: { value: "   " } });
    expect(save.hasAttribute("disabled")).toBe(true);
    const form = note.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("drops note tools that never worked and saves notes to the record", async () => {
    const prior = toast.getHistory().length;
    const mutateAsync = vi.fn().mockResolvedValue({});
    hooks.createNote.mockReturnValue({ isPending: false, mutateAsync });
    const dialog = renderDrawer();
    expect(
      within(dialog).queryByRole("button", { name: "Attach file to note" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "View note history" }),
    ).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Add a note"), {
      target: { value: "Called to thank him." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save note" }));
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        body: "Called to thank him.",
        linkedRecordId: "donor-theodore",
        linkedRecordType: "donor_profile",
        title: "Donor care note: Theodore Lindqvist",
        visibility: "standard",
      }),
    );
    const generatedId: unknown = expect.any(Number);

    expect(toast.getHistory().slice(prior)).toContainEqual({
      title: "CRM note saved",
      type: "success",
      dismissible: true,
      id: generatedId,
      description: "Everyone with CRM access can read it now.",
    });
  });

  it("labels the note box visibly and says who can read the note", () => {
    const dialog = renderDrawer();
    const field = within(dialog).getByLabelText("Add a note");

    const description = document.querySelector<HTMLElement>(
      `[id="${field.getAttribute("aria-describedby") ?? ""}"]`,
    );

    assert.isNotNull(description);
    expect(description?.textContent).toMatch(
      /Staff with CRM access in your organization can read it/,
    );
    expect(
      within(description).getByRole("link", { name: "CRM notes" }),
    ).toHaveProperty("pathname", "/crm/notes");
    // The label is on screen, not only for screen readers.
    expect(within(dialog).getByText("Add a note").className).not.toMatch(
      /sr-only/,
    );
  });

  it("says in the header when the record's type is not known (AL-3544)", () => {
    const drawer = (recordType: string | null) => (
      <QueryProvider>
        <DetailDrawer
          contact={{ ...contact, recordType }}
          onClose={vi.fn<() => void>()}
          onOpenGift={vi.fn<() => void>()}
        />
      </QueryProvider>
    );

    const { rerender } = render(drawer(null));
    expect(screen.getByText("Type not known")).toBeTruthy();
    rerender(drawer("church"));
    expect(screen.getByText("Church")).toBeTruthy();
    expect(screen.queryByText("Type not known")).toBeNull();
  });

  it("keeps the record title outside the scrolling notes and activity", () => {
    const dialog = within(renderDrawer());
    const note = dialog.getByLabelText("Add a note");

    const title = dialog.getByRole("heading", {
      name: "Theodore Lindqvist",
      level: 2,
    });

    const body = note.closest('[data-slot="scroll-area-viewport"]');
    assert.isNotNull(body);
    expect(body.contains(title)).toBe(false);
    expect(dialog.queryByText("CRM record")).toBeNull();
  });

  it("titles the drawer with the record name and offers no canned summary", () => {
    const dialog = renderDrawer();
    expect(
      within(dialog).getByRole("heading", {
        level: 2,
        name: "Theodore Lindqvist",
      }),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: /summary/i }),
    ).toBeNull();
    expect(dialog.textContent).not.toMatch(/next touchpoint|Next step/);
  });

  it("highlights the record's notes and the fund it gives most to, from its data", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          donor: {
            ...detailWith().donor,
            notesPreview: "Prefers a call after major gifts.",
          },
          support: {
            ...detailWith().support,
            byFund: [
              { amountCents: 10_000, fundId: "fund-a", fundName: "Clinic" },
              { amountCents: 50_000, fundId: "fund-b", fundName: "Schools" },
            ],
          },
        }),
      ),
    );
    const dialog = renderDrawer();

    const highlights = within(dialog).getByRole("region", {
      name: "Highlights",
    });

    expect(highlights.textContent).toContain(
      "Prefers a call after major gifts.",
    );
    expect(highlights.textContent).toContain("Schools");
    expect(highlights.textContent).not.toContain("Clinic");
  });

  it("never reads a failed detail load as a record with no notes", () => {
    hooks.detail.mockReturnValue({
      ...query(undefined),
      isError: true,
      error: new Error("Failed to load CRM record detail (500)"),
    });
    const dialog = renderDrawer();
    expect(dialog.textContent).not.toContain("No notes on file yet");
    expect(
      within(dialog).queryByRole("region", { name: "Highlights" }),
    ).toBeNull();
  });

  it("says when a record has no gifts yet", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          support: {
            ...detailWith().support,
            lifetimeGivingCents: 0,
            lastGiftAt: null,
          },
        }),
      ),
    );
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
    expect(within(activity).getByText("No gifts recorded yet")).toBeTruthy();
  });

  it.each([
    { lifetimeGivingCents: 241_000, lastGiftAt: null, amount: "$2,410.00" },
    { lifetimeGivingCents: 0, lastGiftAt: contact.lastGiftAt, amount: "$0.00" },
  ])(
    "points to the summary without assuming why the gift list is empty at $amount",
    ({ lifetimeGivingCents, lastGiftAt, amount }) => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            support: {
              ...detailWith().support,
              lifetimeGivingCents,
              lastGiftAt,
            },
          }),
        ),
      );
      const dialog = renderDrawer();

      const history = within(dialog).getByRole("region", {
        name: "Gift history",
      });

      expect(within(dialog).getByText(amount)).toBeTruthy();
      expect(within(history).getByText("No gifts listed here")).toBeTruthy();
      expect(history.textContent).toMatch(/summary above/i);
      expect(history.textContent).not.toMatch(
        /imported gifts|no gifts recorded/i,
      );
    },
  );

  it("names gift history and the timeline while both are loading", () => {
    hooks.detail.mockReturnValue({ ...query(undefined), isLoading: true });
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });

    const history = within(activity).getByRole("region", {
      name: "Gift history",
    });

    expect(within(history).getByRole("status").textContent).toBe(
      "Loading gift history…",
    );
    expect(
      within(history).queryByText(/No gifts recorded yet|No gifts listed here/),
    ).toBeNull();
    expect(
      within(activity).queryByText("No activity recorded yet."),
    ).toBeNull();
    expect(within(activity).getByText("Loading timeline…")).toBeTruthy();
  });

  it("states the 100-gift cap once", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          giftHistory: [fullGiftRow("gift-1", "2026-10-25T10:31:00.000Z")],
          giftHistoryTruncated: true,
        }),
      ),
    );
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
    expect(within(activity).getByText("First 100 shown")).toBeTruthy();
    expect(within(activity).queryByText(/capped at the 100/)).toBeNull();
  });

  describe("possible duplicates", () => {
    const cutNotice = "More possible duplicates exist than are listed here.";

    function renderDuplicateAlert(
      overrides: Partial<CrmDonorDetailResponse> = {},
    ) {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            duplicateWarnings: [
              {
                id: "candidate-1",
                candidateId: "donor-2",
                candidateLabel: "Pat Partner",
                confidence: null,
                score: null,
                reason: "Possible duplicate of Pat Partner",
              },
            ],
            ...overrides,
          }),
        ),
      );

      return within(renderDrawer()).getByRole("alert");
    }

    it("says in the warning, after the list, that more exist when the list is cut", () => {
      const alert = renderDuplicateAlert({ duplicateWarningsTruncated: true });
      const notice = within(alert).getByText(cutNotice);
      const list = within(alert).getByRole("list");

      expect(within(alert).getByText("Possible duplicate record")).toBeTruthy();
      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
      expect(list.contains(notice)).toBe(false);
      expect(
        list.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it.each([
      ["the list is complete", { duplicateWarningsTruncated: false }],
      ["an older server does not say", {}],
    ])("lists the duplicates without the notice when %s", (_, overrides) => {
      const alert = renderDuplicateAlert(overrides);

      expect(
        within(alert).getByText("Possible duplicate of Pat Partner"),
      ).toBeTruthy();
      expect(screen.queryByText(cutNotice)).toBeNull();
    });
  });

  it("marks only received gifts with a plus, not pledges or other activity", () => {
    hooks.detail.mockReturnValue(
      query(
        detailWith({
          timeline: [
            {
              id: "activity-pledge",
              kind: "activity",
              occurredAt: "2026-10-20T12:00:00.000Z",
              title: "Pledged $5,000 at the Kenya vision dinner",
              description: null,
              amountCents: 500_000,
              currencyCode: "USD",
              paymentStatus: null,
              source: "platform",
              visibility: "standard",
            },
            {
              id: "gift-1",
              kind: "gift",
              occurredAt: "2026-10-25T12:00:00.000Z",
              title: "Gift received",
              description: null,
              amountCents: 100_000,
              currencyCode: "USD",
              paymentStatus: "completed",
              source: "platform",
              visibility: "standard",
            },
          ],
        }),
      ),
    );
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
    expect(within(activity).getByText("+$1,000.00")).toBeTruthy();
    expect(within(activity).getByText("$5,000.00")).toBeTruthy();
    expect(within(activity).queryByText("+$5,000.00")).toBeNull();
  });

  it.each([
    { amountCents: 0, display: "€0.00" },
    { amountCents: -1234, display: "-€12.34" },
    { amountCents: 1234, display: "€12.34" },
    { amountCents: null, display: null },
    { amountCents: Number.NaN, display: null },
    { amountCents: Number.POSITIVE_INFINITY, display: null },
    { amountCents: Number.NEGATIVE_INFINITY, display: null },
  ])(
    "shows only finite amounts for a pending gift of $amountCents cents",
    ({ amountCents, display }) => {
      hooks.detail.mockReturnValue(
        query(
          detailWith({
            timeline: [
              {
                id: "gift-pending",
                kind: "gift",
                occurredAt: "2026-10-25T12:00:00.000Z",
                title: "Gift pending",
                description: null,
                amountCents,
                currencyCode: "EUR",
                paymentStatus: "pending",
                source: "platform",
                visibility: "standard",
              },
            ],
          }),
        ),
      );

      const timeline = within(renderDrawer()).getByRole("region", {
        name: "Timeline",
      });

      expect(within(timeline).getByText("Gift pending")).toBeTruthy();
      expect(
        within(timeline).queryByText(/€|\$|NaN|∞/)?.textContent ?? null,
      ).toBe(display);
    },
  );

  it("prints an undated gift's day as the day it was started, and no day at all when there is none", () => {
    const entry = {
      kind: "gift" as const,
      description: null,
      amountCents: 5000,
      currencyCode: "USD",
      paymentStatus: "pending" as const,
      source: "platform" as const,
      visibility: "standard" as const,
    };

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          timeline: [
            {
              ...entry,
              id: "gift:started",
              title: "Gift waiting for review",
              occurredAt: "2026-12-22T12:00:00.000Z",
              dateKind: "started",
            },
            {
              ...entry,
              id: "gift:undated",
              title: "Gift pending",
              occurredAt: "",
            },
          ],
        }),
      ),
    );

    const timeline = within(renderDrawer()).getByRole("region", {
      name: "Timeline",
    });

    const [started, undated] = within(timeline).getAllByRole("listitem");

    expect(started?.textContent).toContain("Started Dec 22, 2026");
    expect(undated?.querySelector("time")).toBeNull();
    expect(undated?.textContent).toContain("No gift date yet");
  });

  it("adds a plus only to gifts that settled, and says what happened to the rest", () => {
    const giftEntry = (
      id: string,
      title: string,
      paymentStatus: "completed" | "pending" | "failed" | "refunded",
    ) => ({
      id,
      kind: "gift" as const,
      occurredAt: "2026-10-25T12:00:00.000Z",
      title,
      description: null,
      amountCents: 100_000,
      currencyCode: "USD",
      paymentStatus,
      source: "platform" as const,
      visibility: "standard" as const,
    });

    hooks.detail.mockReturnValue(
      query(
        detailWith({
          timeline: [
            giftEntry("gift-ok", "Gift received", "completed"),
            giftEntry("gift-failed", "Gift failed", "failed"),
            giftEntry("gift-pending", "Gift pending", "pending"),
            giftEntry("gift-refunded", "Gift refunded", "refunded"),
          ],
        }),
      ),
    );
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });

    const items = within(activity)
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.includes("Gift "));

    const text = items.map((item) => item.textContent ?? "");
    expect(text.filter((line) => line.includes("+$1,000.00"))).toHaveLength(1);
    expect(text.find((line) => line.includes("Gift received"))).toContain(
      "+$1,000.00",
    );

    for (const title of ["Gift failed", "Gift pending", "Gift refunded"]) {
      const line = text.find((entry) => entry.includes(title));
      expect(line).toContain("$1,000.00");
      expect(line).not.toContain("+$");
    }
  });

  it("reports a failed detail load once, with a working Retry", () => {
    const refetch = vi.fn().mockResolvedValue({ data: undefined });
    hooks.detail.mockReturnValue({
      ...query(undefined),
      isError: true,
      error: new Error("Failed to load CRM record detail (500)"),
      refetch,
    });
    const dialog = renderDrawer();
    const activity = within(dialog).getByRole("tabpanel", { name: "Activity" });
    const alert = within(activity).getByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't load gift history and timeline",
    );
    expect(within(activity).queryByText(/No timeline entries yet/)).toBeNull();
    expect(within(activity).queryByText("No gifts recorded yet")).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});

describe("CRM record owner", () => {
  // A ?donor= link to a record outside the loaded grid pages builds the drawer
  // record from the detail read. Its owner comes from the assignment key even
  // while an older server also sends the legacy login.
  let toCrmRecordFromDetail: typeof import("../../../../../apps/admin/app/(app)/crm/types").toCrmRecordFromDetail;

  beforeAll(async () => {
    ({ toCrmRecordFromDetail } =
      await import("../../../../../apps/admin/app/(app)/crm/types"));
    DetailDrawer = Drawer;
  }, 120_000);

  beforeEach(() => {
    hooks.createNote.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn().mockResolvedValue({}),
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((media: string) => ({
        matches: false,
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    globalThis.ResizeObserver = DrawerResizeObserver;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  function detailOwnedBy(
    ownerAssignmentId: string | null,
    byMissionary: CrmDonorDetailResponse["support"]["byMissionary"],
    missionaryName: string | null = null,
  ) {
    const base = detailWith();

    return detailWith({
      donor: { ...base.donor, ownerAssignmentId, missionaryName },
      support: { ...base.support, byMissionary },
    });
  }

  async function renderOwner(detail: CrmDonorDetailResponse) {
    hooks.detail.mockReturnValue(query(detail));

    // A fresh cache per render, so one test's owner lookup never answers
    // another's.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <DetailDrawer
          contact={toCrmRecordFromDetail(detail)}
          onClose={vi.fn<() => void>()}
          onOpenGift={vi.fn<() => void>()}
        />
      </QueryClientProvider>,
    );

    const dialog = screen.getByRole("dialog", {
      name: "Theodore Lindqvist",
    });

    const initialOwner =
      within(dialog).getByText(ownerLabel).nextElementSibling;

    assert.isNotNull(initialOwner);
    const initialValue = initialOwner.textContent;
    fireEvent.click(within(dialog).getByRole("tab", { name: "Properties" }));
    await within(dialog).findByRole("tabpanel", { name: "Properties" });
    const owner = within(dialog).getByText(ownerLabel).nextElementSibling;
    assert.instanceOf(owner, HTMLElement);
    expect(owner.textContent).toBe(initialValue);

    return owner;
  }

  it("maps the assignment even when an older detail response names another worker's login", () => {
    const detail = detailOwnedBy("worker-a", [], "Priya Nair");
    const donor = { ...detail.donor, missionaryId: "login-b" };
    expect(toCrmRecordFromDetail({ ...detail, donor })).toMatchObject({
      ownerAssignmentId: "worker-a",
      assignedMissionaryName: "Priya Nair",
    });
  });

  async function openWorkspace(
    rows: CrmGridRow[],
    detail: CrmDonorDetailResponse | undefined,
  ) {
    const { default: Workspace } =
      await import("../../../../../apps/admin/app/(app)/crm/page-client");

    const grid = {
      hasIncompleteRows: false as const,
      dataUpdatedAt: 0,
      listKey: "list",
      isError: false,
      isLoading: false,
      isFetchingMore: false,
      isUpdating: false,
      hasMore: false,
      tableError: null,
      columnFilters: [],
      sorting: [],
      onFiltersChange: vi.fn<() => void>(),
      onSortingChange: vi.fn<() => void>(),
      onRefresh: vi.fn<() => Promise<void>>(),
      onRetry: vi.fn<() => void>(),
      refreshError: null,
      loadMore: vi.fn<() => void>(),
    };

    hooks.detail.mockReturnValue({
      ...query(detail),
      dataUpdatedAt: detail ? 1000 : 0,
    });
    hooks.grid.mockReturnValue({ ...grid, rows });

    const workspace = () => (
      <QueryProvider>
        <Workspace />
      </QueryProvider>
    );

    const view = render(workspace());

    const dialog = await screen.findByRole("dialog", {
      name: "Theodore Lindqvist",
    });

    fireEvent.click(within(dialog).getByRole("tab", { name: "Properties" }));
    await within(dialog).findByRole("tabpanel", { name: "Properties" });

    const expectOwner = (label: string) => {
      const value = within(dialog).getByText(ownerLabel).parentElement;
      assert.isNotNull(value);
      expect(within(value).getByText(label)).toBeTruthy();
      expect(value.innerHTML).not.toContain("worker-a");
    };

    return {
      dialog,
      expectOwner,
      showRows: (next: CrmGridRow[]) => {
        hooks.grid.mockReturnValue({ ...grid, rows: next });
        view.rerender(workspace());
      },
      showDetail: (next: CrmDonorDetailResponse, dataUpdatedAt: number) => {
        hooks.detail.mockReturnValue({ ...query(next), dataUpdatedAt });
        view.rerender(workspace());
      },
      failDetail: () => {
        hooks.detail.mockReturnValue({ ...query(undefined), isError: true });
        view.rerender(workspace());
      },
    };
  }

  it.each(["worker-a", "worker-b"])(
    "shows one assignment and keeps the same name in gift support for %s",
    async (missionaryId) => {
      const { dialog, expectOwner } = await openWorkspace(
        [],
        detailOwnedBy(
          "worker-a",
          [{ missionaryId, missionaryName: "Priya Nair", amountCents: 5000 }],
          "Priya Nair",
        ),
      );

      expectOwner("Priya Nair");
      expect(
        within(dialog).getByText("Gives most to").nextElementSibling
          ?.textContent,
      ).toBe("Priya Nair");

      const properties = within(dialog).getByRole("tabpanel", {
        name: "Properties",
      });

      expect(within(properties).getByRole("listitem").textContent).toBe(
        "Priya Nair",
      );
    },
  );

  it("keeps the owner accurate as a deep-linked record loads into the grid", async () => {
    const { dialog, expectOwner, showRows } = await openWorkspace(
      [],
      detailOwnedBy("worker-a", []),
    );

    expectOwner("Assigned (name unavailable)");

    const row = {
      ...contact,
      displayName: "Theodore from grid",
      ownerAssignmentId: "worker-a",
      assignedMissionaryName: null,
    };

    showRows([row]);
    expect(within(dialog).getByText("Theodore from grid")).toBeTruthy();

    expectOwner("Assigned (name unavailable)");

    showRows([{ ...row, ownerAssignmentId: null }]);

    expectOwner("No owner shown");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a detail-only deep link responsive when the initial read has no version", async () => {
    const initial = detailOwnedBy("worker-a", [], "Priya Nair");

    const { dialog, expectOwner, showDetail } = await openWorkspace([], {
      ...initial,
      donor: { ...initial.donor, updatedAt: null },
    });

    expectOwner("Priya Nair");

    expect(
      within(dialog).getByRole("tabpanel", { name: "Properties" }),
    ).toBeTruthy();
    showDetail(detailOwnedBy(null, []), 2000);

    expectOwner("No owner shown");
  });

  it("updates the owner independently of the grid's cache baseline through filtering and errors", async () => {
    const row = { ...contact, ownerAssignmentId: "worker-a" };

    const { dialog, expectOwner, showRows, showDetail, failDetail } =
      await openWorkspace([row], undefined);

    expectOwner("Priya Nair");

    failDetail();

    expectOwner("Priya Nair");

    const detail = detailOwnedBy("worker-b", [
      {
        missionaryId: "worker-b",
        missionaryName: "Gift Recipient",
        amountCents: 14_700,
      },
    ]);

    const donor = {
      ...detail.donor,
      name: "New detail name",
      updatedAt: "2026-10-31T18:07:00.000001+02:00",
    };

    showDetail({ ...detail, donor }, 1000);

    expectOwner("Assigned (name unavailable)");

    expect(within(dialog).getByText(contact.displayName)).toBeTruthy();
    showRows([{ ...row }]);
    showRows([]);
    expect(within(dialog).getByText(donor.name)).toBeTruthy();

    expectOwner("Assigned (name unavailable)");

    failDetail();

    expectOwner("Assigned (name unavailable)");

    showRows([row]);
    showDetail(
      {
        ...detail,
        donor: {
          ...donor,
          missionaryName: "Ruth Okafor",
          updatedAt: "2026-10-31T16:07:00.000002Z",
        },
      },
      2000,
    );

    expectOwner("Ruth Okafor");

    showRows([
      {
        ...row,
        updatedAt: "2026-10-31T16:07:00.000003Z",
        ownerAssignmentId: null,
        assignedMissionaryName: null,
      },
    ]);

    expectOwner("No owner shown");

    showRows([]);
    showDetail({ ...detail, donor }, 3000);

    expectOwner("No owner shown");

    expect(within(dialog).getByText(donor.name)).toBeTruthy();
  });

  it("requires a strictly newer comparable version for the same record before replacing the grid owner", async () => {
    const row = {
      ...contact,
      ownerAssignmentId: "worker-a",
      updatedAt: "2026-10-31T16:07:00.1234Z",
    };

    const detail = detailOwnedBy(null, []);

    const { dialog, expectOwner, showDetail, showRows, failDetail } =
      await openWorkspace([row], undefined);

    expect(
      within(dialog).getByRole("tabpanel", { name: "Properties" }),
    ).toBeTruthy();

    const nextDetail = (updatedAt: string | null, id = row.id) => ({
      ...detail,
      donor: {
        ...detail.donor,
        id,
        updatedAt,
        createdAt: "2026-12-01T00:00:00Z",
      },
    });

    for (const timestamp of [
      null,
      "not a date",
      "2026-11-31T12:00:00Z",
      "2026-11-01",
      "2026-10-31T17:07:00.123400+01:00",
      "2026-10-31T16:07:00.123399Z",
    ]) {
      showDetail(nextDetail(timestamp), 1000);

      expectOwner("Priya Nair");
    }

    showDetail(nextDetail("2026-11-01T00:00:00Z", "another-donor"), 2000);

    expectOwner("Priya Nair");

    showRows([{ ...row, updatedAt: "invalid" }]);
    showDetail(nextDetail("2026-11-01T00:00:00Z"), 3000);

    expectOwner("Priya Nair");

    showRows([row]);

    expectOwner("No owner shown");

    failDetail();
    showRows([]);

    expectOwner("No owner shown");
  });

  it("shows no owner for a blank key and blank name", async () => {
    const owner = await renderOwner(detailOwnedBy("   ", [], "   "));

    expect(within(owner).getByText("No owner shown")).toBeTruthy();
  });

  it("names a deep-linked record's owner from the detail read", async () => {
    const owner = await renderOwner(
      detailOwnedBy(
        "missionary-owner",
        [
          {
            missionaryId: "missionary-top",
            missionaryName: "Top Recipient",
            amountCents: 90_000,
          },
        ],
        "Priya Nair",
      ),
    );

    expect(owner.textContent).toContain("Priya Nair");
    expect(owner.textContent).not.toContain("Top Recipient");
    expect(owner.textContent).not.toContain("name unavailable");

    // The owner comes with the record; no search from the browser.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not show the top gift recipient as the owner", async () => {
    const owner = await renderOwner(
      detailOwnedBy("missionary-owner", [
        {
          missionaryId: null,
          missionaryName: "Unassigned missionary",
          amountCents: 200_000,
        },
        {
          missionaryId: "missionary-top",
          missionaryName: "Top Recipient",
          amountCents: 90_000,
        },
      ]),
    );

    expect(owner.textContent).not.toContain("Unassigned missionary");
    expect(owner.textContent).not.toContain("Top Recipient");
    // The record has an owner whose name this read does not carry.
    expect(owner.textContent).toContain("Assigned (name unavailable)");
  });

  it("does not fill in a missing owner name from a gift to the same worker", async () => {
    // A gift label can still be available when the owner read has no name.
    const owner = await renderOwner(
      detailOwnedBy("missionary-owner", [
        {
          missionaryId: "missionary-owner",
          missionaryName: "Top Recipient",
          amountCents: 90_000,
        },
      ]),
    );

    expect(owner.textContent).not.toContain("Top Recipient");
    expect(owner.textContent).toContain("Assigned (name unavailable)");
  });

  it("names the owner from the grid row once the record is loaded", async () => {
    hooks.detail.mockReturnValue(
      query(
        detailOwnedBy("missionary-owner", [
          {
            missionaryId: "missionary-top",
            missionaryName: "Top Recipient",
            amountCents: 90_000,
          },
        ]),
      ),
    );
    const dialog = renderDrawer();
    const owner = within(dialog).getByText(ownerLabel).parentElement;
    assert.isNotNull(owner);
    expect(owner.textContent).toContain("Priya Nair");
    expect(owner.textContent).not.toContain("Top Recipient");
  });

  it("does not infer an owner from a legacy login or gift recipient", async () => {
    const detail = detailOwnedBy(null, [
      {
        missionaryId: "missionary-top",
        missionaryName: "Top Recipient",
        amountCents: 90_000,
      },
    ]);

    const donor = { ...detail.donor, missionaryId: "login-b" };
    const owner = await renderOwner({ ...detail, donor });

    expect(owner.textContent).toContain("No owner shown");
    expect(owner.textContent).not.toContain("Top Recipient");
  });
});

describe("CRM gift history rows", () => {
  let GiftHistoryRows: typeof import("../../../../../apps/admin/app/(app)/crm/gift-history-rows").GiftHistoryRows;
  let GiftInlineActionControls: typeof import("../../../../../apps/admin/app/(app)/crm/gift-inline-action-controls").GiftInlineActionControls;

  beforeAll(async () => {
    ({ GiftHistoryRows } =
      await import("../../../../../apps/admin/app/(app)/crm/gift-history-rows"));
    ({ GiftInlineActionControls } =
      await import("../../../../../apps/admin/app/(app)/crm/gift-inline-action-controls"));
  }, 120_000);

  afterEach(() => {
    cleanup();
  });

  function giftRow(
    id: string,
    receiptStatus: CrmGiftHistoryRow["shared"]["receiptStatus"],
    crmPostStatus: CrmGiftHistoryRow["shared"]["crmPostStatus"],
  ): CrmGiftHistoryRow {
    const base = fullGiftRow(id, "2026-10-25T10:31:00.000Z");

    return {
      ...base,
      amountCents: 10_000,
      receiptStatus,
      crmPostStatus,
      shared: {
        ...base.shared,
        amountCents: 10_000,
        receiptStatus,
        crmPostStatus,
      },
    };
  }

  const newestFirst: CrmGiftHistoryViewSettings["filtersSort"] = {
    sortField: "giftDate",
    sortDirection: "desc",
    paymentStatus: "all",
    issue: "all",
  };

  function rowsElement(
    rows: ReturnType<typeof giftRow>[],
    {
      statusLine = true,
      filtersSort = newestFirst,
    }: {
      statusLine?: boolean;
      filtersSort?: CrmGiftHistoryViewSettings["filtersSort"];
    } = {},
  ) {
    return (
      <GiftHistoryRows
        giftRows={rows}
        onOpenGift={vi.fn<() => void>()}
        onPinRowAction={vi.fn<() => void>()}
        onRunOperation={vi.fn<() => void>()}
        tablePreferences={undefined}
        viewSettings={{
          columns: { designation: true, statusLine },
          filtersSort,
        }}
      />
    );
  }

  function renderRows(
    rows: ReturnType<typeof giftRow>[],
    options: { statusLine?: boolean } = {},
  ) {
    return render(rowsElement(rows, options));
  }

  it("announces one short summary of the list, never its rows", () => {
    const first = giftRow("gift-1", "sent", null);
    const second = giftRow("gift-2", "sent", null);
    const view = render(rowsElement([first, second]));
    const list = view.getByRole("list");
    // Re-sorted, filtered or updated rows must not be read aloud.
    expect(list.closest("[aria-live]")).toBeNull();
    expect(list.querySelector("[aria-live], [role='status']")).toBeNull();
    const status = view.getByRole("status");
    expect(status.contains(list)).toBe(false);
    expect(status.textContent).toBe("Showing 2 gifts, newest first");

    // The same region announces a re-sort, a filter and an empty view.
    view.rerender(
      rowsElement([second], {
        filtersSort: { ...newestFirst, sortField: "amountCents" },
      }),
    );
    expect(view.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Showing 1 gift, largest amount first");
    view.rerender(
      rowsElement([first], {
        filtersSort: { ...newestFirst, sortDirection: "asc" },
      }),
    );
    expect(status.textContent).toBe("Showing 1 gift, oldest first");

    view.rerender(rowsElement([]));
    expect(view.queryByRole("list")).toBeNull();
    expect(view.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("No gifts match the current view filters.");
    // The empty message is the visible status, not a second copy of it.
    expect(
      view.getAllByText("No gifts match the current view filters."),
    ).toHaveLength(1);
    expect(status.className).not.toContain("sr-only");
  });

  function descriptionOf(element: HTMLElement) {
    return (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ");
  }

  function withShared(
    row: ReturnType<typeof giftRow>,
    shared: Partial<CrmGiftHistoryRow["shared"]>,
  ) {
    return { ...row, shared: { ...row.shared, ...shared } };
  }

  it("never shows a failed, pending or refunded gift as received money", () => {
    const view = renderRows(
      [
        giftRow("gift-ok", "sent", null),
        withShared(giftRow("gift-failed", "not_sent", null), {
          paymentStatus: "failed",
        }),
        withShared(giftRow("gift-pending", "not_sent", null), {
          paymentStatus: "pending",
        }),
        withShared(giftRow("gift-refunded", "sent", null), {
          paymentStatus: "refunded",
          refundState: "refunded",
        }),
      ],
      // Payment state stays on screen even when receipt lines are hidden.
      { statusLine: false },
    );

    const [ok, failed, pending, refunded] = view.getAllByRole("listitem");
    assert.isDefined(ok);
    assert.isDefined(failed);
    assert.isDefined(pending);
    assert.isDefined(refunded);
    expect(ok.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
    expect(failed.textContent).toContain("Failed");
    expect(pending.textContent).toContain("Pending");
    expect(refunded.textContent).toContain("Refunded");

    // The status is part of the gift's accessible description.
    const open = within(failed).getByRole("button", {
      name: /^Open gift detail/,
    });

    expect(descriptionOf(open)).toContain("Failed");
  });

  it("labels an imported gift and a voided one, and opens no contribution detail for either", () => {
    const imported = {
      ...withShared(giftRow("posted-import", "not_sent", null), {
        amountNetOfRefunds: true,
        receiptSuppressed: true,
      }),
      postedOnly: true as const,
      recordedOutsideAsym: true as const,
    };

    const voided = {
      ...withShared(giftRow("posted-void", "not_sent", null), {
        paymentStatus: "reversed",
        amountNetOfRefunds: true,
        receiptSuppressed: true,
      }),
      postedOnly: true as const,
      recordedOutsideAsym: true as const,
      voided: true as const,
    };

    const view = renderRows([
      imported,
      voided,
      giftRow("gift-asym", "sent", null),
    ]);

    const rows = view.getAllByRole("listitem");

    const importedRow = rows.find(
      (row) =>
        !row.textContent?.includes("Voided") &&
        row.textContent?.includes("Recorded outside Asym"),
    );

    const voidedRow = rows.find((row) => row.textContent?.includes("Voided"));

    assert.isDefined(importedRow);
    assert.isDefined(voidedRow);

    expect(importedRow.textContent).toContain("Recorded outside Asym");
    expect(importedRow.textContent).toContain("No receipt from Asym");
    expect(importedRow.textContent).not.toContain("Receipt not sent");
    expect(voidedRow.textContent).toContain("Recorded outside Asym");
    expect(voidedRow.textContent).not.toContain("Reversed");

    expect(
      view.getAllByRole("button", { name: /^Open gift detail/ }),
    ).toHaveLength(1);
    expect(within(importedRow).queryByRole("button")).toBeNull();
    expect(within(voidedRow).queryByRole("button")).toBeNull();
  });

  function importedToTargets(
    id: string,
    targets: { fund?: string; missionary?: string; amount: number }[],
  ): CrmGiftHistoryRow {
    const total = targets.reduce((sum, target) => sum + target.amount, 0);

    const funds = [
      { id: "fund-general", name: "General Fund" },
      { id: "fund-water", name: "Clean Water Initiative" },
    ];

    return buildCrmPostedGiftHistoryRow({
      gift: {
        id,
        donation_id: null,
        gift_date: "2024-08-01",
        posted_at: "2026-12-01T10:00:00.000Z",
        currency: "usd",
        posted_cents: total,
        current_cents: total,
        recorded_outside_asym: true,
        lines: targets.map((target) => ({
          fund_id: target.fund ?? null,
          missionary_id: target.missionary ?? null,
          cents: target.amount,
        })),
      },
      donor: { id: contact.id, name: "Theodore Lindqvist", email: null },
      funds: new Map(
        funds.map((fund) => [
          fund.id,
          {
            ...fund,
            missionary_id: null,
            goal_amount: null,
            start_date: null,
            end_date: null,
          },
        ]),
      ),
      missionaries: new Map([
        ["worker-grace", "Grace Ndlovu"],
        ["worker-unlinked", null],
      ]),
    });
  }

  it("names the worker an imported gift went to, and keeps General Fund and split gifts as they are", () => {
    const view = renderRows([
      importedToTargets("import-worker", [
        { missionary: "worker-grace", amount: 6000 },
      ]),
      importedToTargets("import-unlinked-worker", [
        { missionary: "worker-unlinked", amount: 4000 },
      ]),
      importedToTargets("import-general", [
        { fund: "fund-general", amount: 2500 },
      ]),
      importedToTargets("import-split", [
        { fund: "fund-water", amount: 1000 },
        { missionary: "worker-grace", amount: 2000 },
      ]),
    ]);

    const rowFor = (amount: string) => {
      const row = view
        .getAllByRole("listitem")
        .find((item) => item.textContent?.includes(amount));

      assert.isDefined(row);

      return row;
    };

    expect(rowFor("$60.00").textContent).toContain("Grace Ndlovu");
    expect(rowFor("$60.00").textContent).not.toContain("General Fund");
    expect(rowFor("$40.00").textContent).toContain("Unnamed missionary");
    expect(rowFor("$40.00").textContent).not.toContain("General Fund");
    expect(rowFor("$25.00").textContent).toContain("General Fund");
    expect(rowFor("$30.00").textContent).toContain("2 designations");
    expect(rowFor("$30.00").textContent).not.toContain("Grace Ndlovu");
  });

  it("names the worker of a gift given through Asym to a worker in its detail button", () => {
    const view = renderRows([
      buildCrmGiftHistoryRow({
        donation: {
          id: "asym-worker",
          donor_id: contact.id,
          missionary_id: "worker-grace",
          fund_id: null,
          amount: 5000,
          currency: "usd",
          status: "completed",
          gift_date: "2026-10-25",
          refund_amount: 0,
          refunded_at: null,
          created_at: "2026-10-25T10:31:00.000Z",
          updated_at: "2026-10-25T10:31:00.000Z",
        },
        donor: { id: contact.id, name: "Theodore Lindqvist", email: null },
        fund: null,
        missionary: { id: "worker-grace", display_name: "Grace Ndlovu" },
        stagedGift: null,
      }),
    ]);

    expect(
      view.getByRole("button", {
        name: "Open gift detail for $50.00 to Grace Ndlovu",
      }),
    ).toBeDefined();
    expect(view.getByRole("listitem").textContent).not.toContain(
      "General Fund",
    );
  });

  it("flags a partly refunded gift", () => {
    const view = renderRows([
      withShared(giftRow("gift-partial", "sent", null), {
        refundState: "partial_refund",
      }),
    ]);

    const [row] = view.getAllByRole("listitem");
    assert.isDefined(row);
    expect(row.textContent).toContain("Partially refunded");
    // Still a completed gift: no second payment badge.
    expect(row.textContent).not.toContain("Completed");
  });

  it("names each gift's actions menu after its gift", () => {
    const actions: CrmGiftHistoryRow["inlineActions"] = {
      nextBestActionType: null,
      entries: [
        {
          actionType: "resend_receipt",
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "low",
        },
      ],
    };

    const view = renderRows([
      { ...giftRow("gift-a", "sent", null), inlineActions: actions },
      {
        ...withShared(giftRow("gift-b", "sent", null), {
          giftDate: "2026-09-12T10:31:00.000Z",
        }),
        inlineActions: actions,
      },
    ]);

    expect(
      view.getByRole("button", {
        name: "More actions for $100.00 gift on Oct 25, 2026 to Clean Water Initiative",
      }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", {
        name: "More actions for $100.00 gift on Sep 12, 2026 to Clean Water Initiative",
      }),
    ).toBeTruthy();
  });

  it("flags a failed receipt with one badge and leaves retired CRM posting out", () => {
    const view = renderRows([
      giftRow("gift-ok", "sent", "posted"),
      giftRow("gift-receipt-failed", "failed", "blocked"),
      giftRow("gift-crm-blocked", "sent", "blocked"),
    ]);

    const [ok, failed, blocked] = view.getAllByRole("listitem");
    assert.isDefined(ok);
    assert.isDefined(failed);
    assert.isDefined(blocked);
    expect(ok.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
    expect(ok.textContent).toContain("Receipt sent");

    const failedBadges = failed.querySelectorAll('[data-slot="badge"]');
    expect(failedBadges).toHaveLength(1);
    const failedBadge = failedBadges[0];
    assert.isDefined(failedBadge);
    expect(failedBadge.textContent).toBe("Receipt failed");

    // CRM posting is retired: a stale post state is history in the gift
    // sheet, never a badge here that staff cannot act on.
    expect(blocked.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);

    for (const row of [ok, failed, blocked]) {
      expect(row.textContent).not.toMatch(/CRM (posted|blocked|not required)/);
    }
  });

  it("tells same-amount gifts to the same fund apart by date", () => {
    const first = giftRow("gift-a", "sent", "posted");

    const second = {
      ...giftRow("gift-b", "sent", "posted"),
      shared: {
        ...giftRow("gift-b", "sent", "posted").shared,
        giftDate: "2026-09-12T10:31:00.000Z",
      },
    };

    const view = renderRows([first, second]);

    const [a, b] = view.getAllByRole("button", {
      name: "Open gift detail for $100.00 to Clean Water Initiative",
    });

    assert.isDefined(a);
    assert.isDefined(b);

    expect(descriptionOf(a)).toContain("Oct 25, 2026");
    expect(descriptionOf(b)).toContain("Sep 12, 2026");
  });

  it("says once, visibly, which row action is pinned and lets the viewer unpin it", () => {
    const onPinRowAction = vi.fn<(id: string | null) => void>();

    const pinnedRow: CrmGiftHistoryRow = {
      ...giftRow("gift-pinned", "sent", "posted"),
      inlineActions: {
        nextBestActionType: null,
        entries: [
          {
            actionType: "resend_receipt",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "low",
          },
        ],
      },
    };

    const view = render(
      <GiftHistoryRows
        giftRows={[
          pinnedRow,
          { ...pinnedRow, id: "gift-2", donationId: "gift-2" },
        ]}
        onOpenGift={vi.fn<() => void>()}
        onPinRowAction={onPinRowAction}
        onRunOperation={vi.fn<() => void>()}
        tablePreferences={{
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "resend_receipt", schemaVersion: 1 },
          tenantDefault: null,
        }}
        viewSettings={{
          columns: { designation: true, statusLine: true },
          filtersSort: newestFirst,
        }}
      />,
    );

    const notes = view.getAllByText(/is the action on every gift/);
    expect(notes).toHaveLength(1);
    // Rows read "Send receipt" or "Resend receipt" by receipt state, so
    // the note names both rather than contradicting the sent rows.
    const note1 = notes[0];
    assert.isDefined(note1);
    expect(note1.textContent).toContain("Send or resend receipt");
    // A quiet one-line note: no tinted box or second pin glyph (each
    // pinned row action already carries one).
    const note2 = notes[0];
    assert.isDefined(note2);
    const note = note2.closest("p");
    assert.isNotNull(note);
    expect(note.className).not.toContain("bg-muted");
    expect(note.querySelector("svg")).toBeNull();

    // The way back reads as a control beside the note (not a link-styled
    // word inside the sentence), and sits on its own when phones wrap it.
    const useSuggested = view.getByRole("button", {
      name: "Use suggested actions",
    });

    expect(note.contains(useSuggested)).toBe(false);
    expect(useSuggested.getAttribute("data-variant")).toBe("outline");
    expect(useSuggested.parentElement).toBe(note.parentElement);
    fireEvent.click(useSuggested);
    expect(onPinRowAction).toHaveBeenCalledWith(null);
  });

  it("names a pinned row action as pinned", async () => {
    const view = render(
      <GiftInlineActionControls
        inlineActions={{
          nextBestActionType: "resend_receipt",
          entries: [
            {
              actionType: "resend_receipt",
              available: true,
              blockedReason: null,
              nextStep: null,
              riskLevel: "low",
            },
          ],
        }}
        preferences={{
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "resend_receipt", schemaVersion: 1 },
          tenantDefault: null,
        }}
        onRunOperation={vi.fn<() => void>()}
        onPinChange={vi.fn<() => void>()}
      />,
    );

    const button = view.getByRole("button", { name: "Send receipt, pinned" });
    // A shared tooltip, which keyboard users get too, not a native title.
    expect(button.getAttribute("title")).toBeNull();
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    fireEvent.mouseEnter(button);
    fireEvent.mouseMove(button);
    await expect(
      view.findByText(
        "Pinned row action. Change it in this gift's More actions menu.",
        undefined,
        { timeout: 2000 },
      ),
    ).resolves.toBeTruthy();
  });
});
