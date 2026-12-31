// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}

import { contributionRequests } from "./contribution-requests";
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

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type {
  CrmDonorDetailResponse,
  CrmGiftHistoryRow,
  CrmTablePreferencesResponse,
} from "@asym/database/types";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  LEGACY_CORRECTION_RETIRED_NEXT_STEP,
  LEGACY_CORRECTION_RETIRED_REASON,
  receiptAvailability,
} from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { buildInlineContributionActions } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

type CrmPageComponent =
  typeof import("../../../../../apps/admin/app/(app)/crm/page").default;

type WorkspaceInputs = React.ComponentProps<typeof CrmWorkspace>;

type DrawerInputs = React.ComponentProps<typeof RecordDrawer>;

type HistoryInputs = React.ComponentProps<typeof GiftHistoryView>["settings"];

const readGrid =
  vi.fn<
    (
      options: Parameters<
        typeof import("@asym/database/hooks").useAdminCrmRecordsInfiniteGrid
      >[0],
    ) => WorkspaceInputs["records"]
  >();

const readDetail = vi.fn<(id: string | null) => WorkspaceInputs["detail"]>();

const createNote = vi.fn<(id: string) => DrawerInputs["createNoteMutation"]>();

const tablePreferencesQuery =
  vi.fn<() => HistoryInputs["tablePreferencesQuery"]>();

const savePinMutation =
  vi.fn<() => HistoryInputs["savePinMutation"] & { isPending: boolean }>();

const saveTenantDefaultMutation =
  vi.fn<
    () => HistoryInputs["saveTenantDefaultMutation"] & { isPending: boolean }
  >();

const saveViewSettingsMutation =
  vi.fn<
    () => HistoryInputs["saveViewSettingsMutation"] & { isPending: boolean }
  >();

const namedViewsQuery = vi.fn<() => HistoryInputs["namedViewsQuery"]>();

const createViewMutation =
  vi.fn<() => HistoryInputs["createViewMutation"] & { isPending: boolean }>();

const updateViewMutation =
  vi.fn<() => HistoryInputs["updateViewMutation"] & { isPending: boolean }>();

const deleteViewMutation =
  vi.fn<() => HistoryInputs["deleteViewMutation"] & { isPending: boolean }>();

function Drawer(
  props: Omit<
    React.ComponentProps<typeof RecordDrawer>,
    "detailQuery" | "createNoteMutation"
  >,
) {
  return (
    <RecordDrawer
      {...props}
      detailQuery={readDetail(props.contact.id)}
      createNoteMutation={createNote(props.contact.id)}
    />
  );
}

function renderRecords(selection: CrmSelection) {
  return (
    <CrmWorkspace
      selection={selection}
      records={readGrid({
        initialColumnFilters: selection.initialUrlState.columnFilters,
        initialSorting: selection.initialUrlState.sorting,
      })}
      detail={readDetail(selection.selectedDonorId)}
      Drawer={Drawer}
    />
  );
}

function renderHistory(props: GiftHistorySectionProps) {
  return (
    <GiftHistoryView
      {...props}
      settings={{
        tablePreferencesQuery: tablePreferencesQuery(),
        savePinMutation: savePinMutation(),
        saveViewSettingsMutation: saveViewSettingsMutation(),
        saveTenantDefaultMutation: saveTenantDefaultMutation(),
        namedViewsQuery: namedViewsQuery(),
        createViewMutation: createViewMutation(),
        updateViewMutation: updateViewMutation(),
        deleteViewMutation: deleteViewMutation(),
      }}
    />
  );
}

const routerPushMock =
  vi.fn<(url: string, options?: { scroll?: boolean }) => void>();

const routerReplaceMock =
  vi.fn<(url: string, options?: { scroll?: boolean }) => void>();

let mockSearch = "";
const routeListeners = new Set<() => void>();

function syncMockSearchFromRouterUrl(url: string) {
  const queryIndex = url.indexOf("?");
  mockSearch = queryIndex === -1 ? "" : url.slice(queryIndex + 1);

  for (const listener of routeListeners) {
    listener();
  }
}

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  push: routerPushMock,
  replace: routerReplaceMock,
  bfcacheId: "crm",
};

function subscribeToRoute(listener: () => void) {
  routeListeners.add(listener);

  return () => {
    routeListeners.delete(listener);
  };
}

function CrmProviders({ children }: { children: React.ReactNode }) {
  const search = useSyncExternalStore(subscribeToRoute, () => mockSearch);
  const params = useMemo(() => new URLSearchParams(search), [search]);

  return (
    <QueryProvider>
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
    </QueryProvider>
  );
}

const DONOR_RECORD_ID = "record-donor-1";
const DONATION_ID = "00000000-0000-4000-8000-00000000d001";

const abortSignal: unknown = expect.any(AbortSignal);

const crmGridRow = {
  id: DONOR_RECORD_ID,
  recordType: "individual",
  displayName: "Alice Johnson",
  title: null,
  primaryOrganization: null,
  primaryContactLine: "alice@example.com",
  location: null,
  lifecycleStatus: "active",
  lastGiftAt: "2026-05-01T00:00:00.000Z",
  lifetimeGiving: 25_000,
  fundsGivenToSummary: null,
  lastTouchAt: null,
  nextTaskSummary: null,
  portalAccessLabel: "none" as const,
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  avatarUrl: null,
  email: "alice@example.com",
  phone: null,
  notesPreview: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-05-01T00:00:00.000Z",
};

const sharedGiftFields: CrmGiftHistoryRow["shared"] = {
  recurringLinkState: "none",
  donationId: DONATION_ID,
  amountCents: 25_000,
  currencyCode: "USD",
  giftDate: "2026-05-01",
  donorId: "donor-1",
  donorName: "Alice Johnson",
  designationSummary: {
    fundId: "fund-1",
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
};

const crmDonorDetail: CrmDonorDetailResponse & {
  giftHistory: [CrmGiftHistoryRow];
} = {
  donor: {
    id: DONOR_RECORD_ID,
    name: "Alice Johnson",
    title: null,
    email: "alice@example.com",
    phone: null,
    organization: null,
    location: null,
    status: "active",
    type: "individual",
    profileId: null,
    ownerAssignmentId: null,
    notesPreview: null,
    tags: [],
    avatarUrl: null,
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
  },
  giftHistory: [
    {
      shared: sharedGiftFields,
      id: DONATION_ID,
      donationId: DONATION_ID,
      amountCents: 25_000,
      currencyCode: "USD",
      giftDate: "2026-05-01",
      paymentStatus: "completed",
      receiptStatus: "sent",
      crmPostStatus: "posted",
      refundState: "none",
      correctionState: "none",
      fundId: "fund-1",
      fundName: "Clean Water Initiative",
      missionaryId: null,
      missionaryName: null,
      stagedGiftId: "staged-1",
      twentyRecordId: null,
    },
  ],
  giftHistoryTruncated: false,
  timelineActivityTruncated: false,
  timelineCommunicationTruncated: false,
  timeline: [],
  duplicateWarnings: [],
  support: {
    lifetimeGivingCents: 25_000,
    lastGiftAt: "2026-05-01T00:00:00.000Z",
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

/**
 * The viewer these tests simulate: donor-care staff who can request
 * corrections and manage receipts, but cannot apply corrections, retry CRM
 * posts, run refunds, or use provider actions (#270 / ADR-CD-024).
 */
const VIEWER_CAPABILITIES = [
  "contributions.view_detail",
  "contributions.request_corrections",
  "contributions.manage_receipts",
];

interface GiftScenario {
  intakeFormat?: "legacy_header" | "line_based";
  stagedGiftStatus?: string;
  viewerCapabilities?: string[];
}

/**
 * Canonical server-side detail for the gift these tests use: an offline gift
 * (no provider ids) with a posted staged gift and a completed payment, built
 * through the real read model so every derived field matches production.
 */
function buildServerDetail(donationId: string, options?: GiftScenario) {
  const detail = buildContributionDetail({
    donation: {
      id: donationId,
      tenantId: "tenant-1",
      donorId: "donor-1",
      intakeFormat: options?.intakeFormat ?? "line_based",
      missionaryId: null,
      fundId: "fund-1",
      amount: 25_000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: null,
      stripeChargeId: null,
      giftDate: "2026-05-01",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: "2026-05-01T00:00:00.000Z",
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    },
    donor: {
      id: "donor-1",
      profileId: null,
      name: "Alice Johnson",
      email: "alice@example.com",
      phone: null,
      location: null,
      organization: null,
    },
    fund: { id: "fund-1", name: "Clean Water Initiative" },
    stagedGift: {
      id: "staged-1",
      status: options?.stagedGiftStatus ?? "posted",
      crmPostStatus: "posted",
      reviewReason: null,
      twentyRecordId: null,
    },
  });

  const { stagedGift } = detail;

  return {
    ...detail,
    shared: { ...detail.shared, receiptStatus: "sent" as const },
    receipt: { ...detail.receipt, status: "sent" },
    actionAvailability: detail.actionAvailability.map((entry) =>
      entry.actionType === "resend_receipt" && stagedGift
        ? receiptAvailability(
            { ...stagedGift, receiptStatus: "sent" },
            detail.effective.paymentStatus,
            detail.isLineBasedGift,
          )
        : entry,
    ),
  };
}

function contributionDetailPayloadFor(
  donationId: string,
  options?: GiftScenario,
) {
  return {
    requestId: "req-crm",
    contribution: projectContributionDetailForViewer(
      buildServerDetail(donationId, options),
      options?.viewerCapabilities ?? VIEWER_CAPABILITIES,
    ),
  };
}

function inlineActionsFor(donationId: string, options?: GiftScenario) {
  const detail = buildServerDetail(donationId, options);

  return buildInlineContributionActions({
    availability: detail.actionAvailability,
    isLineBasedGift: detail.isLineBasedGift,
    isPostedLineBasedGift: detail.isPostedLineBasedGift,
    viewerCapabilities: options?.viewerCapabilities ?? VIEWER_CAPABILITIES,
  });
}

const contributionDetailPayload = contributionDetailPayloadFor(DONATION_ID);

function crmDonorDetailFor(donationId: string, options?: GiftScenario) {
  return {
    ...crmDonorDetail,
    giftHistory: [
      {
        ...crmDonorDetail.giftHistory[0],
        id: donationId,
        donationId,
        shared: { ...sharedGiftFields, donationId },
        inlineActions: inlineActionsFor(donationId, options),
      },
    ],
  };
}

let CrmPage: CrmPageComponent;
const { serveGift, verifyRequests } = contributionRequests();

function mockQuery<T>(partial: {
  data: T;
  refetch?: () => Promise<{ isError: boolean; error?: Error | null }>;
}) {
  return {
    isError: false,
    isPending: false,
    dataUpdatedAt: 0,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn().mockResolvedValue({ isError: false }),
    ...partial,
  };
}

function installDom() {
  // Vitest owns the jsdom Window; its document getter cannot be replaced.
  document.body.replaceChildren();

  if (
    Element.prototype.getAnimations === undefined ||
    Element.prototype.getAnimations === null
  ) {
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: () => [],
    });
  }

  globalThis.requestAnimationFrame = (frame) => window.setTimeout(frame, 0);
  globalThis.cancelAnimationFrame = (id) => window.clearTimeout(id);
  Object.defineProperty(globalThis.window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

describe("apps/admin/app/(app)/crm gift detail entry", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const pageModule =
      await import("../../../../../apps/admin/app/(app)/crm/page");

    CrmPage = pageModule.default;
  }, 120_000);

  beforeEach(() => {
    mockSearch = "";
    getQueryClient().setQueryData(["admin-crm-tag-options"], []);
    routerPushMock.mockImplementation((url: string) => {
      syncMockSearchFromRouterUrl(url);
    });
    routerReplaceMock.mockImplementation((url: string) => {
      syncMockSearchFromRouterUrl(url);
    });
    serveGift(null, vi.fn());
    installDom();

    readGrid.mockReturnValue({
      hasIncompleteRows: false,
      dataUpdatedAt: 0,
      listKey: "list",
      isError: false,
      columnFilters: [],
      hasMore: false,
      isFetchingMore: false,
      isLoading: false,
      isUpdating: false,
      loadMore: vi.fn<() => void>(),
      onFiltersChange: vi.fn<() => void>(),
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onRetry: vi.fn<() => void>(),
      onSortingChange: vi.fn<() => void>(),
      refreshError: null,
      rows: [crmGridRow],
      sorting: [],
      tableError: null,
    });
    readDetail.mockReturnValue(mockQuery({ data: crmDonorDetail }));
    createNote.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn().mockResolvedValue({}),
    });
    tablePreferencesQuery.mockReturnValue(mockQuery({ data: undefined }));
    savePinMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
    saveTenantDefaultMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
    saveViewSettingsMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
    namedViewsQuery.mockReturnValue(mockQuery({ data: undefined }));
    createViewMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
    updateViewMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
    deleteViewMutation.mockReturnValue({
      isPending: false,
      mutate: vi.fn<() => void>(),
    });
  }, 90_000);

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();

    verifyRequests();
  });

  it.each([
    { amountCents: 1, currencyCode: "USD", display: "$0.01" },
    { amountCents: 1234, currencyCode: "USD", display: "$12.34" },
    { amountCents: 7500, currencyCode: "USD", display: "$75.00" },
    { amountCents: 1234, currencyCode: "EUR", display: "€12.34" },
  ])(
    "shows a $amountCents-cent gift consistently in history and activity",
    async ({ amountCents, currencyCode, display }) => {
      mockSearch = `donor=${DONOR_RECORD_ID}`;
      readDetail.mockReturnValue(
        mockQuery<CrmDonorDetailResponse>({
          data: {
            ...crmDonorDetail,
            giftHistory: [
              {
                ...crmDonorDetail.giftHistory[0],
                amountCents,
                currencyCode,
                shared: { ...sharedGiftFields, amountCents, currencyCode },
              },
            ],
            timeline: [
              {
                amountCents,
                currencyCode,
                description: "Clean Water Initiative",
                id: `gift:${DONATION_ID}`,
                kind: "gift",
                occurredAt: "2026-05-01T00:00:00.000Z",
                paymentStatus: "completed",
                source: "platform",
                title: "Gift received",
                visibility: "standard",
              },
            ],
          },
        }),
      );

      const view = render(
        <CrmProviders>
          <CrmPage />
        </CrmProviders>,
      );

      await expect(
        view.findByRole("button", {
          name: `Open gift detail for ${display} to Clean Water Initiative`,
        }),
      ).resolves.toBeTruthy();
      expect(view.getByText(`+${display}`)).toBeTruthy();
    },
  );

  it.each([0, null])(
    "does not show an activity amount when its cents value is %s",
    async (amountCents) => {
      mockSearch = `donor=${DONOR_RECORD_ID}`;
      readDetail.mockReturnValue(
        mockQuery<CrmDonorDetailResponse>({
          data: {
            ...crmDonorDetail,
            timeline: [
              {
                amountCents,
                currencyCode: null,
                description: null,
                id: "activity:no-amount",
                kind: "activity",
                occurredAt: "2026-05-01T00:00:00.000Z",
                paymentStatus: null,
                source: "platform",
                title: "Call logged",
                visibility: "standard",
              },
            ],
          },
        }),
      );

      const view = render(
        <CrmProviders>
          <CrmPage />
        </CrmProviders>,
      );

      await expect(view.findByText("Call logged")).resolves.toBeTruthy();
      expect(view.queryByText(/^\+\$/)).toBeNull();
    },
  );

  it("treats fallback activity amounts as integer cents", async () => {
    readDetail.mockReturnValue(mockQuery({ data: undefined }));

    const view = render(
      <CrmProviders>
        <Drawer
          contact={{
            ...crmGridRow,
            activities: [
              {
                id: "activity:1",
                type: "gift",
                date: "2026-05-01T00:00:00.000Z",
                title: "Gift received",
                amount: 1234,
              },
            ],
          }}
          onClose={vi.fn<() => void>()}
          onOpenGift={vi.fn<() => void>()}
        />
      </CrmProviders>,
    );

    await expect(view.findByText("$12.34")).resolves.toBeTruthy();
    // Its payment state is unknown, so it does not read as money received.
    expect(view.queryByText("+$12.34")).toBeNull();
  });

  it("opens the shared contribution detail for the same donation.id the Hub uses", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;

    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(contributionDetailPayload),
    );

    serveGift(DONATION_ID, fetchMock);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const giftButton = await view.findByRole("button", {
      name: /open gift detail for \$250\.00/i,
    });

    fireEvent.click(giftButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/admin/contribution-operations/${DONATION_ID}`,
        {
          credentials: "same-origin",
          headers: new Headers({ accept: "application/json" }),
          signal: abortSignal,
          cache: "no-store",
        },
      );

      const detail = fetchMock.mock.calls.find(
        ([url]) => url === `/api/admin/contribution-operations/${DONATION_ID}`,
      );

      assert.isDefined(detail);
      expect([...new Headers(detail[1]?.headers).entries()]).toEqual([
        ["accept", "application/json"],
      ]);
    });

    expect(routerPushMock).toHaveBeenCalledWith(
      `/crm?donor=${DONOR_RECORD_ID}&gift=${DONATION_ID}`,
      { scroll: false },
    );

    await expect(
      view.findByText("Clean Water Initiative"),
    ).resolves.toBeTruthy();
    expect(view.getAllByText("Alice Johnson").length).toBeGreaterThan(0);
  });

  it("smart close returns to the donor drawer with route state preserved", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayload,
    });

    serveGift(DONATION_ID, fetchMock);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const giftButton = await view.findByRole("button", {
      name: /open gift detail for \$250\.00/i,
    });

    fireEvent.click(giftButton);

    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        `/crm?donor=${DONOR_RECORD_ID}&gift=${DONATION_ID}`,
        { scroll: false },
      );
    });

    const closeButton = await view.findByRole("button", {
      name: /close contribution details/i,
    });

    const pushCallsBeforeClose = routerPushMock.mock.calls.length;
    fireEvent.click(closeButton);

    // Smart close (ADR-CD-023): strip only gift from route state; donor survives.
    // Router mocks mirror navigation into mockSearch so params.delete("gift") is
    // load-bearing after row-click open (same contract as the Hub smart-close test).
    await waitFor(() => {
      expect(routerReplaceMock).toHaveBeenLastCalledWith(
        `/crm?donor=${DONOR_RECORD_ID}`,
        { scroll: false },
      );
    });
    expect(routerPushMock).toHaveBeenCalledTimes(pushCallsBeforeClose);

    await waitFor(() => {
      expect(
        view.queryByRole("button", { name: /close contribution details/i }),
      ).toBeNull();
    });
    expect(
      view.getByRole("button", { name: /open gift detail for \$250\.00/i }),
    ).toBeTruthy();
  });

  it("restores focus to the originating gift row after closing detail", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    serveGift(
      DONATION_ID,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayload,
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const giftButton = await view.findByRole("button", {
      name: /open gift detail for \$250\.00/i,
    });

    giftButton.focus();
    fireEvent.click(giftButton);

    const closeButton = await view.findByRole("button", {
      name: /close contribution details/i,
    });

    fireEvent.click(closeButton);

    // Focus return (ADR-CD-023): the deferred focus restore wins over the
    // sheet's focus-trap cleanup and lands back on the opener row.
    await waitFor(() => {
      expect(document.activeElement).toBe(giftButton);
    });
  });

  it("renders the next-best action and a grouped, filtered more-actions menu", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d002";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayloadFor(donationId),
    });

    serveGift(donationId, fetchMock);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    // One server-computed next-best action per row (#270).
    await expect(
      view.findByRole("button", { name: "Resend receipt" }),
    ).resolves.toBeTruthy();

    const trigger = view.getByRole("button", { name: /^More actions for / });
    fireEvent.click(trigger);

    // Capability/state-filtered entries grouped by operation category.
    await expect(view.findByText("Correction")).resolves.toBeTruthy();
    expect(view.getByText("Receipt")).toBeTruthy();
    expect(view.getByText("Correct gift amount")).toBeTruthy();
    expect(view.getByText("Correct fund designation")).toBeTruthy();
    expect(view.getByText("Pin row action")).toBeTruthy();
    expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
    ).toBe(false);
    // Provider-touching actions require their direct capabilities even when
    // approval policy routes them through a request. Request-only staff never
    // receive refund entries, blocked or otherwise.
    expect(view.queryByText("Refund")).toBeNull();
    expect(view.queryByText("Refund gift")).toBeNull();
    // Entries the server filtered out by capability never render.
    expect(view.queryByText("Approve and post gift")).toBeNull();
  });

  it("restores donor drawer deep links even when the donor is off the loaded grid", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readGrid.mockReturnValue({
      hasIncompleteRows: false,
      dataUpdatedAt: 0,
      listKey: "list",
      isError: false,
      columnFilters: [],
      hasMore: false,
      isFetchingMore: false,
      isLoading: false,
      isUpdating: false,
      loadMore: vi.fn<() => void>(),
      onFiltersChange: vi.fn<() => void>(),
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onRetry: vi.fn<() => void>(),
      onSortingChange: vi.fn<() => void>(),
      refreshError: null,
      rows: [],
      sorting: [],
      tableError: null,
    });
    serveGift(
      DONATION_ID,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayload,
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await expect(view.findByText("Gift history")).resolves.toBeTruthy();
    expect(view.getAllByText("Alice Johnson").length).toBeGreaterThan(0);
    await expect(
      view.findByRole("button", {
        name: /open gift detail for \$250\.00/i,
      }),
    ).resolves.toBeTruthy();
  });

  it("submits inline operations through the shared contract and stays in CRM", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d003";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    let resolveDetailRefetch: (value: { isError: boolean }) => void = () => {};

    const detailRefetch = vi.fn(
      () =>
        new Promise<{ isError: boolean }>((resolve) => {
          resolveDetailRefetch = resolve;
        }),
    );

    readDetail.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId),
        refetch: detailRefetch,
      }),
    );

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          init,
          json: async () => ({
            result: {
              auditEventId: "audit-9",
              approvalStatus: "applied",
              taskIds: [],
              canonicalContribution: {},
            },
            requestId: "req-action",
          }),
        };
      }

      return {
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Resend receipt" }),
    );

    // The reusable operation shell opens with the shared contract context.
    const shell = await view.findByTestId("contribution-operation-shell");

    // The gift's receipt was sent, so the shell offers a resend.
    const submit = await within(shell).findByRole("button", {
      name: "Resend receipt",
    });

    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    await waitFor(() => {
      expect(detailRefetch).toHaveBeenCalledWith();
    });
    expect(view.queryByText("Updated just now")).toBeNull();

    await act(async () => {
      resolveDetailRefetch({ isError: false });
    });

    // The result stays in CRM — no navigation away.
    await expect(
      view.findByTestId("operation-result-panel"),
    ).resolves.toBeTruthy();
    expect(view.getByText(/audit event: audit-9/i)).toBeTruthy();
    expect(routerPushMock).not.toHaveBeenCalled();

    // Same shared operation contract as contribution detail.
    const actionCall = fetchMock.mock.calls.find(([url]) =>
      url.includes("/actions"),
    );

    const body = z
      .looseObject({ idempotencyKey: z.string() })
      .parse(JSON.parse(z.string().parse(actionCall?.[1]?.body)));

    expect(body).toMatchObject({
      actionType: "resend_receipt",
      contributionId: donationId,
      stagedGiftId: "staged-1",
      sourceSurface: "donor_crm_record",
      expectedRevision:
        contributionDetailPayloadFor(donationId).contribution.revision,
      payload: {},
    });
    expect(body.idempotencyKey).toBeTypeOf("string");
    expect(body.idempotencyKey.length).toBeGreaterThan(10);

    // Freshness appears only after the shared row refetch succeeds.
    expect(view.getByText("Updated just now")).toBeTruthy();
  });

  it("keeps inline success visible when the CRM row refetch fails", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d010";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const refetchError = new Error("CRM gift history refresh failed");

    const detailRefetch = vi.fn().mockResolvedValue({
      error: refetchError,
      isError: true,
    });

    readDetail.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId),
        refetch: detailRefetch,
      }),
    );

    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          init,
          json: async () => ({
            result: {
              auditEventId: "audit-refresh-failed",
              approvalStatus: "applied",
              taskIds: [],
              canonicalContribution: {},
            },
            requestId: "req-action",
          }),
        };
      }

      return {
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Resend receipt" }),
    );
    const shell = await view.findByTestId("contribution-operation-shell");

    // The gift's receipt was sent, so the shell offers a resend.
    const submit = await within(shell).findByRole("button", {
      name: "Resend receipt",
    });

    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    await expect(
      within(shell).findByText("Operation completed."),
    ).resolves.toBeTruthy();
    const warning = await within(shell).findByRole("alert");
    expect(warning.textContent).toMatch(/displayed gift data may be stale/i);
    expect(view.queryByText("Updated just now")).toBeNull();
    expect(detailRefetch).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith(
      "Contribution operation succeeded, but refresh failed.",
      [refetchError],
    );
  });

  it("shows the freshness indicator after an overlay operation succeeds and auto-hides it", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";
    mockSearch = `gift=${donationId}`;

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          init,
          json: async () => ({
            result: {
              auditEventId: "audit-10",
              approvalStatus: "applied",
              taskIds: [],
              canonicalContribution: {},
            },
            requestId: "req-action",
          }),
        };
      }

      return {
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    expect(view.queryByText("Updated just now")).toBeNull();

    const sendReceipt = await view.findByRole("button", {
      name: /send receipt/i,
    });

    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    fireEvent.click(sendReceipt);

    // This gift's receipt was already sent, so the sheet asks first.
    const confirmResend = await view.findByRole("alertdialog", {
      name: "Resend receipt?",
    });

    fireEvent.click(
      within(confirmResend).getByRole("button", { name: "Resend receipt" }),
    );

    const indicator = await view.findByText("Updated just now");
    expect(indicator.textContent).toBe("Updated just now");

    // A successful action keeps the gift open so the refreshed detail sits
    // beside the success toast.
    expect(
      view.getByRole("button", { name: /close contribution details/i }),
    ).toBeTruthy();
    expect(routerReplaceMock).not.toHaveBeenCalledWith("/crm", {
      scroll: false,
    });

    const freshnessTimerCall = setTimeoutSpy.mock.calls.find(
      ([, delay]) => delay === 8000,
    );

    expect(freshnessTimerCall).toBeTruthy();
    act(() => {
      assert.isDefined(freshnessTimerCall);
      freshnessTimerCall[0]();
    });
    expect(view.queryByText("Updated just now")).toBeNull();
    setTimeoutSpy.mockRestore();
  });

  it("blocks retired legacy inline corrections in the menu without opening the operation shell", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";

    const legacy: GiftScenario = {
      intakeFormat: "legacy_header",
      viewerCapabilities: [
        ...VIEWER_CAPABILITIES,
        "contributions.apply_corrections",
      ],
    };

    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId, legacy) }),
    );

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayloadFor(donationId, legacy),
    });

    serveGift(donationId, fetchMock);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: /^More actions for / }),
    );

    const menu = within(await view.findByRole("menu"));
    expect(menu.getAllByText(LEGACY_CORRECTION_RETIRED_REASON)).toHaveLength(1);
    expect(menu.getAllByText(LEGACY_CORRECTION_RETIRED_NEXT_STEP)).toHaveLength(
      1,
    );

    for (const name of ["Correct gift amount", "Correct fund designation"]) {
      const option = menu.getByRole("menuitem", {
        name,
        description: `${LEGACY_CORRECTION_RETIRED_REASON} ${LEGACY_CORRECTION_RETIRED_NEXT_STEP}`,
      });

      expect(option.getAttribute("aria-disabled")).toBe("true");
      expect(within(option).getByText("Blocked")).toBeTruthy();
      fireEvent.click(option);
    }

    expect(
      menu.getByRole("menuitem", {
        name: "Approve and post gift",
        description: /not awaiting finance review.*Approval is only needed/,
      }),
    ).toBeTruthy();
    expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
    ).toBe(false);
  });

  it("submits an active inline approval through the projected detail contract", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00f";

    const reviewOptions = {
      stagedGiftStatus: "needs_review",
      viewerCapabilities: [
        ...VIEWER_CAPABILITIES,
        "contributions.apply_corrections",
      ],
    };

    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const detailRefetch = vi.fn().mockResolvedValue({ isError: false });
    readDetail.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId, reviewOptions),
        refetch: detailRefetch,
      }),
    );

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          init,
          json: async () => ({
            result: {
              auditEventId: "audit-10",
              approvalStatus: "applied",
              taskIds: [],
              canonicalContribution: {},
            },
            requestId: "req-action",
          }),
        };
      }

      return {
        ok: true,
        json: async () =>
          contributionDetailPayloadFor(donationId, reviewOptions),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: /approve and post gift/i }),
    );

    const shell = await view.findByTestId("contribution-operation-shell");
    expect(
      within(shell).queryByText(/not available for the current gift/i),
    ).toBeNull();

    const submit = await within(shell).findByRole("button", {
      name: /approve and post gift/i,
    });

    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    await expect(
      view.findByTestId("operation-result-panel"),
    ).resolves.toBeTruthy();
    expect(routerPushMock).not.toHaveBeenCalled();

    const actionCall = fetchMock.mock.calls.find(([url]) =>
      url.includes("/actions"),
    );

    const body: unknown = JSON.parse(z.string().parse(actionCall?.[1]?.body));

    expect(body).toMatchObject({
      actionType: "approve_staged_gift",
      contributionId: donationId,
      stagedGiftId: "staged-1",
      sourceSurface: "donor_crm_record",
      expectedRevision: contributionDetailPayloadFor(donationId, reviewOptions)
        .contribution.revision,
    });
    expect(detailRefetch).toHaveBeenCalledWith();
  });

  it("opens the full contribution detail from the result panel without leaving CRM", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          json: async () => ({
            result: {
              auditEventId: "audit-10",
              approvalStatus: "applied",
              taskIds: [],
              canonicalContribution: {},
            },
            requestId: "req-action",
          }),
        };
      }

      return {
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Resend receipt" }),
    );
    const shell = await view.findByTestId("contribution-operation-shell");

    // The gift's receipt was sent, so the shell offers a resend.
    const submit = await within(shell).findByRole("button", {
      name: "Resend receipt",
    });

    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    const resultPanel = await view.findByTestId("operation-result-panel");
    // Success alone never navigates — the detail open is an explicit choice.
    expect(routerPushMock).not.toHaveBeenCalled();

    fireEvent.click(
      within(resultPanel).getByRole("button", {
        name: "View full contribution detail",
      }),
    );

    // The shell closes and the shared detail overlay opens in place.
    await waitFor(() => {
      expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
    });
    await expect(view.findByText("Contribution details")).resolves.toBeTruthy();

    // The only navigation is the CRM gift deep link — never a route away.
    expect(routerPushMock).toHaveBeenCalledExactlyOnceWith(
      `/crm?donor=${DONOR_RECORD_ID}&gift=${donationId}`,
      { scroll: false },
    );

    for (const [route] of routerPushMock.mock.calls) {
      expect(route).toMatch(/^\/crm(\?|$)/);
    }
  });

  it("returns focus to the triggering row action when the operation shell closes", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00d";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", { name: "Resend receipt" });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const shell = await view.findByTestId("contribution-operation-shell");

    // Wait for the authoritative detail form before selecting Cancel. The
    // loading state intentionally has its own Cancel button, which is replaced
    // when current gift values arrive.
    await within(shell).findByText("$250.00");
    fireEvent.click(within(shell).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
    });
    // The dialog restores focus to the element focused before it opened,
    // so keyboard staff land back on the row action they came from.
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("strips malformed gift deep links while preserving donor context", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}&gift=not-a-uuid`;
    const fetchMock = vi.fn();
    serveGift(null, fetchMock);

    render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await waitFor(() => {
      expect(routerReplaceMock).toHaveBeenCalledWith(
        `/crm?donor=${DONOR_RECORD_ID}`,
        { scroll: false },
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a valid pinned action as the row action", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d004";

    const postedOptions = {
      stagedGiftStatus: "posted",
      viewerCapabilities: [
        ...VIEWER_CAPABILITIES,
        "contributions.apply_corrections",
      ],
    };

    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId, postedOptions) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "resend_receipt", schemaVersion: 1 },
          tenantDefault: null,
        },
      }),
    );
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () =>
          contributionDetailPayloadFor(donationId, postedOptions),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await expect(
      view.findByRole("button", { name: /^(re)?send receipt/i }),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: /approve and post gift/i }),
    ).toBeNull();
  });

  it("falls back from a blocked pin to the tenant default with explanation", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d005";

    const postedOptions = {
      stagedGiftStatus: "posted",
      viewerCapabilities: [
        ...VIEWER_CAPABILITIES,
        "contributions.apply_corrections",
      ],
    };

    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId, postedOptions) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "refund", schemaVersion: 1 },
          tenantDefault: { actionId: "resend_receipt", schemaVersion: 1 },
        },
      }),
    );
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () =>
          contributionDetailPayloadFor(donationId, postedOptions),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await expect(
      view.findByRole("button", { name: /^(re)?send receipt/i }),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: /approve and post gift/i }),
    ).toBeNull();
    expect(view.getByRole("note").textContent).toMatch(
      /pinned action .* isn't available to you/i,
    );
  });

  it("falls back to approval when a pinned resend is blocked until posting", async () => {
    const options = {
      stagedGiftStatus: "needs_review",
      viewerCapabilities: [
        ...VIEWER_CAPABILITIES,
        "contributions.apply_corrections",
      ],
    };

    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(DONATION_ID, options) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "resend_receipt", schemaVersion: 1 },
          tenantDefault: { actionId: "approve_staged_gift", schemaVersion: 1 },
        },
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await expect(
      view.findByRole("button", { name: /approve and post gift/i }),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: /^(re)?send receipt/i }),
    ).toBeNull();
  });

  it("pins a row action by stable operation id from the menu", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d006";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    const pinMutate = vi.fn<() => void>();
    savePinMutation.mockReturnValue({
      isPending: false,
      mutate: pinMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", {
      name: /^More actions for /,
    });

    fireEvent.click(trigger);

    const subTrigger = await view.findByText("Pin row action");
    fireEvent.click(subTrigger);

    const pinOption = await view.findByRole("menuitemradio", {
      name: "Correct gift amount",
    });

    fireEvent.click(pinOption);

    await waitFor(() => {
      expect(pinMutate).toHaveBeenCalledWith(
        "amount_correction",
        expect.anything(),
      );
    });
  });

  it("applies view settings columns, filter, and sort to the gift list", async () => {
    const giftA = "00000000-0000-4000-8000-00000000d007";
    const giftB = "00000000-0000-4000-8000-00000000d008";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const base = crmDonorDetailFor(giftA).giftHistory[0];
    assert.isDefined(base);
    readDetail.mockReturnValue(
      mockQuery({
        data: {
          ...crmDonorDetail,
          giftHistory: [
            base,
            {
              ...base,
              id: giftB,
              donationId: giftB,
              amountCents: 10_000,
              shared: {
                ...sharedGiftFields,
                donationId: giftB,
                amountCents: 10_000,
              },
            },
          ],
        },
      }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: null,
            schemaVersion: 1,
            settings: {
              columns: { designation: false },
              filtersSort: {
                sortField: "amountCents",
                sortDirection: "asc",
                paymentStatus: "all",
              },
            },
          },
          tenantDefault: null,
        },
      }),
    );
    serveGift(
      giftA,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(giftA),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const giftButtons = await view.findAllByRole("button", {
      name: /open gift detail for/i,
    });

    // Ascending amount sort puts the $100 gift first.
    expect(giftButtons[0]?.textContent).toContain("$100.00");
    expect(giftButtons[1]?.textContent).toContain("$250.00");
    // The designation column is hidden by the user preference.
    expect(view.queryByText("Clean Water Initiative")).toBeNull();
  });

  it("shows no matches in a saved Needs attention view when only retired CRM posting was blocked", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery<CrmDonorDetailResponse>({
        data: {
          ...crmDonorDetail,
          giftHistory: [
            {
              ...crmDonorDetail.giftHistory[0],
              crmPostStatus: "blocked",
              shared: { ...sharedGiftFields, crmPostStatus: "blocked" },
            },
          ],
        },
      }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery<CrmTablePreferencesResponse>({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: null,
            schemaVersion: 1,
            settings: { filtersSort: { issue: "needs_attention" } },
          },
          tenantDefault: null,
        },
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const history = await view.findByRole("region", { name: "Gift history" });
    expect(within(history).getByRole("status").textContent).toMatch(
      /no gifts match/i,
    );
  });

  it("offers every payment status as a filter and saves the chosen one", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d011";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    const save = vi.fn<() => void>();
    saveViewSettingsMutation.mockReturnValue({
      isPending: false,
      mutate: save,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Gift history view settings" }),
    );

    const filter = within(await view.findByRole("group", { name: "Filter" }));

    expect(
      filter.getAllByRole("menuitemradio").map((choice) => choice.textContent),
    ).toEqual([
      "All payments",
      "Completed only",
      "Pending only",
      "Failed only",
      "Refunded only",
      "Reversed only",
    ]);

    fireEvent.click(
      filter.getByRole("menuitemradio", { name: "Pending only" }),
    );

    expect(save).toHaveBeenCalledWith(
      {
        filtersSort: {
          sortField: "giftDate",
          sortDirection: "desc",
          paymentStatus: "pending",
          issue: "all",
        },
      },
      expect.anything(),
    );
  });

  it("previews a scoped reset before applying it", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d009";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: null,
            schemaVersion: 1,
            settings: { columns: { designation: false } },
          },
          tenantDefault: {
            actionId: null,
            schemaVersion: 1,
            settings: { columns: { designation: true, statusLine: true } },
          },
        },
      }),
    );
    const viewSettingsMutate = vi.fn<() => void>();
    saveViewSettingsMutation.mockReturnValue({
      isPending: false,
      mutate: viewSettingsMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });

    fireEvent.click(trigger);

    const resetSubTrigger = await view.findByText("Reset view settings");
    fireEvent.click(resetSubTrigger);

    fireEvent.click(await view.findByText("Reset columns…"));

    // The reset previews the fallback before anything is applied.
    const preview = await view.findByTestId("view-settings-reset-preview");
    expect(preview.textContent).toMatch(
      /columns return to the organization default/i,
    );
    expect(viewSettingsMutate).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "Reset" }));

    await waitFor(() => {
      expect(viewSettingsMutate).toHaveBeenCalledWith(
        { columns: null },
        expect.anything(),
      );
    });
  });

  it("hides tenant-default management without the server capability flag", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: null,
          tenantDefault: null,
          canManageTenantDefaults: false,
        },
      }),
    );
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });

    fireEvent.click(trigger);

    // The rest of the menu renders; the tenant-default section does not.
    await expect(view.findByText("Reset view settings")).resolves.toBeTruthy();
    expect(
      view.queryByText(/set current settings as organization default/i),
    ).toBeNull();
    expect(view.queryByText("Organization default")).toBeNull();
  });

  it("saves the current resolved settings as the tenant default after confirming", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00d";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: "resend_receipt",
            schemaVersion: 1,
            settings: {
              columns: { designation: false },
              filtersSort: { sortField: "amountCents", sortDirection: "asc" },
            },
          },
          tenantDefault: null,
          canManageTenantDefaults: true,
        },
      }),
    );
    const tenantDefaultMutate = vi.fn<() => void>();
    saveTenantDefaultMutation.mockReturnValue({
      isPending: false,
      mutate: tenantDefaultMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });

    fireEvent.click(trigger);

    fireEvent.click(
      await view.findByText(/set current settings as organization default/i),
    );

    // Publishing to the whole tenant always confirms first, mirroring the
    // reset-preview idiom.
    const confirm = await view.findByTestId("tenant-default-confirm");
    expect(confirm.textContent).toMatch(/everyone in your organization/i);
    expect(tenantDefaultMutate).not.toHaveBeenCalled();

    fireEvent.click(
      within(confirm).getByRole("button", { name: "Set organization default" }),
    );

    // The CURRENT resolved settings (user scopes merged over system defaults)
    // and the effective pin are published wholesale as the tenant default.
    await waitFor(() => {
      expect(tenantDefaultMutate).toHaveBeenCalledWith(
        {
          columns: { designation: false, statusLine: true },
          filtersSort: {
            sortField: "amountCents",
            sortDirection: "asc",
            paymentStatus: "all",
            issue: "all",
          },
          pinnedActionId: "resend_receipt",
        },
        expect.anything(),
      );
    });
  });

  function renderWithStoredPins(
    userPin: string | null,
    tenantPin: string | null,
  ) {
    const donationId = "00000000-0000-4000-8000-00000000d00e";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: userPin,
            schemaVersion: 1,
            settings: null,
          },
          tenantDefault: { actionId: tenantPin, schemaVersion: 1 },
          canManageTenantDefaults: true,
        },
      }),
    );
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    return render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );
  }

  it("lets staff toggle the gift row's receipt status independently of designation", async () => {
    const save = vi.fn<() => void>();
    saveViewSettingsMutation.mockReturnValue({
      isPending: false,
      mutate: save,
    });
    const view = renderWithStoredPins(null, null);

    const history = within(
      await view.findByRole("region", { name: "Gift history" }),
    );

    expect(history.getByText("Receipt sent")).toBeTruthy();
    fireEvent.click(
      history.getByRole("button", { name: "Gift history view settings" }),
    );
    fireEvent.click(
      await view.findByRole("menuitemcheckbox", {
        name: "Receipt status",
        checked: true,
      }),
    );

    expect(save).toHaveBeenCalledWith(
      { columns: { designation: true, statusLine: false } },
      expect.anything(),
    );
  });

  it.each([
    ["retry_crm_posting", null],
    ["retry_staged_gift", null],
    ["stripe_replay", null],
    ["send_receipt", "resend_receipt"],
  ] as const)(
    "copies only a current personal pin when saving a view with %s",
    async (userPin, expected) => {
      const createView = vi.fn<() => void>();
      createViewMutation.mockReturnValue({
        isPending: false,
        mutate: createView,
      });
      const view = renderWithStoredPins(userPin, "fund_correction");
      fireEvent.click(
        await view.findByRole("button", { name: /^Gift history views/ }),
      );
      fireEvent.click(await view.findByText(/Save current as view/));
      const dialog = await view.findByTestId("named-view-name-dialog");
      fireEvent.change(within(dialog).getByLabelText("View name"), {
        target: { value: "December gifts" },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save view" }),
      );
      await waitFor(() =>
        expect(createView).toHaveBeenCalledWith(
          expect.objectContaining({
            name: "December gifts",
            pinnedActionId: expected,
          }),
          expect.anything(),
        ),
      );
    },
  );

  it.each([
    [null, "fund_correction", "fund_correction"],
    ["retry_crm_posting", "fund_correction", "fund_correction"],
    ["retry_staged_gift", "send_receipt", "resend_receipt"],
    [null, "retry_crm_posting", null],
    ["stripe_replay", "retry_staged_gift", null],
  ] as const)(
    "publishes the effective pin from user %s and organization %s",
    async (userPin, tenantPin, expected) => {
      const tenantDefaultMutate = vi.fn<() => void>();
      saveTenantDefaultMutation.mockReturnValue({
        isPending: false,
        mutate: tenantDefaultMutate,
      });
      const view = renderWithStoredPins(userPin, tenantPin);

      const trigger = await view.findByRole("button", {
        name: "Gift history view settings",
      });

      fireEvent.click(trigger);
      fireEvent.click(
        await view.findByText(/set current settings as organization default/i),
      );

      const confirm = await view.findByTestId("tenant-default-confirm");
      fireEvent.click(
        within(confirm).getByRole("button", {
          name: "Set organization default",
        }),
      );

      await waitFor(() => {
        expect(tenantDefaultMutate).toHaveBeenCalledWith(
          expect.objectContaining({ pinnedActionId: expected }),
          expect.anything(),
        );
      });
    },
  );

  it("disables the tenant-default confirm button while the publish is pending", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00f";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: null,
          tenantDefault: null,
          canManageTenantDefaults: true,
        },
      }),
    );
    const tenantDefaultMutate = vi.fn<() => void>();
    // A publish is already in flight: the confirm button must not fire a
    // second tenant-wide write.
    saveTenantDefaultMutation.mockReturnValue({
      isPending: true,
      mutate: tenantDefaultMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });

    fireEvent.click(trigger);
    fireEvent.click(
      await view.findByText(/set current settings as organization default/i),
    );

    const confirm = await view.findByTestId("tenant-default-confirm");

    const confirmButton = within(confirm).getByRole("button", {
      name: "Saving...",
    });

    assert.instanceOf(confirmButton, HTMLButtonElement);
    expect(confirmButton.disabled).toBe(false);
    expect(confirmButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirmButton);
    expect(tenantDefaultMutate).not.toHaveBeenCalled();
  });

  it("applies the default named view automatically when no working preference exists", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00a";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: null,
          tenantDefault: null,
        },
      }),
    );
    namedViewsQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          views: [
            {
              id: "view-1",
              name: "Receipts focus",
              isDefault: true,
              schemaVersion: 1,
              pinnedActionId: "resend_receipt",
              settings: { columns: { designation: false } },
            },
          ],
        },
      }),
    );
    const viewSettingsMutate = vi.fn<() => void>();
    saveViewSettingsMutation.mockReturnValue({
      isPending: false,
      mutate: viewSettingsMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    await waitFor(() => {
      expect(viewSettingsMutate).toHaveBeenCalledWith(
        {
          columns: { designation: false },
          filtersSort: null,
          pinnedActionId: "resend_receipt",
          activeViewId: "view-1",
        },
        expect.anything(),
      );
    });
  });

  it("deleting the default view asks for a replacement default", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00b";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    readDetail.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    tablePreferencesQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: null,
            schemaVersion: 1,
            settings: { activeViewId: "view-1" },
          },
          tenantDefault: null,
        },
      }),
    );
    namedViewsQuery.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          views: [
            {
              id: "view-1",
              name: "Default view",
              isDefault: true,
              schemaVersion: 1,
              pinnedActionId: null,
              settings: null,
            },
            {
              id: "view-2",
              name: "Backup view",
              isDefault: false,
              schemaVersion: 1,
              pinnedActionId: null,
              settings: null,
            },
          ],
        },
      }),
    );
    const deleteMutate = vi.fn<() => void>();
    deleteViewMutation.mockReturnValue({
      isPending: false,
      mutate: deleteMutate,
    });
    serveGift(
      donationId,
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    );

    const view = render(
      <CrmProviders>
        <CrmPage />
      </CrmProviders>,
    );

    // The compact switcher sits near the gift-history toolbar and shows
    // the active view name.
    const switcher = await view.findByRole("button", {
      name: /^Gift history views/,
    });

    expect(switcher.textContent).toContain("Default view");
    fireEvent.click(switcher);

    fireEvent.click(await view.findByText("Delete view…"));

    const dialog = await view.findByTestId("named-view-delete-dialog");
    expect(dialog.textContent).toMatch(/choose another default/i);

    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: /make “backup view” the default/i,
      }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete view" }),
    );

    await waitFor(() => {
      expect(deleteMutate).toHaveBeenCalledWith(
        { viewId: "view-1", nextDefaultViewId: "view-2" },
        expect.anything(),
      );
    });
  });
});
