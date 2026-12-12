/** @vitest-environment jsdom */
/** @vitest-environment-options {"url": "http://localhost/crm"} */

import { QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { buildInlineContributionActions } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

// WP2b, AL-2675: these calls go through the own-API wrapper, whose own suite
// (tests/unit/packages/database/own-api.test.ts) proves what it adds: the
// document's tenant and assignment, and no HTTP cache. Here it passes each
// call through unchanged, so the assertions below still read exactly the
// request the caller sends.
vi.mock("@asym/database/own-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/own-api")>()),
  ownApiFetch: (path: string, init?: RequestInit) =>
    globalThis.fetch(path, init),
}));

type CrmPageComponent =
  typeof import("../../../../../apps/admin/app/(app)/crm/page").default;

const useAdminCrmRecordsInfiniteGridMock = vi.fn();
const useAdminCrmRecordDetailMock = vi.fn();
const useCreateLinkedCrmNoteMock = vi.fn();
const useCrmTablePreferencesMock = vi.fn();
const useSaveCrmRowActionPinMock = vi.fn();
const useSaveCrmTenantDefaultMock = vi.fn();
const useSaveCrmViewSettingsMock = vi.fn();
const useCrmNamedViewsMock = vi.fn();
const useCreateCrmNamedViewMock = vi.fn();
const useUpdateCrmNamedViewMock = vi.fn();
const useDeleteCrmNamedViewMock = vi.fn();

vi.mock("@asym/database/hooks", () => ({
  useAdminCrmTagOptions: () => ({ data: [] }),
  ADMIN_CRM_NAMED_VIEWS_QUERY_KEY: ["admin", "crm", "named-views"],
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY: ["admin", "crm", "records", "detail"],
  ADMIN_CRM_RECORDS_QUERY_KEY: ["admin", "crm", "records"],
  ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY: ["admin", "crm", "table-preferences"],
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: [
    "admin",
    "mission-control",
    "needs-attention",
  ],
  useAdminCrmRecordDetail: useAdminCrmRecordDetailMock,
  useAdminCrmRecordsInfiniteGrid: useAdminCrmRecordsInfiniteGridMock,
  useCreateCrmNamedView: useCreateCrmNamedViewMock,
  useCreateLinkedCrmNote: useCreateLinkedCrmNoteMock,
  useCrmNamedViews: useCrmNamedViewsMock,
  useCrmTablePreferences: useCrmTablePreferencesMock,
  useDeleteCrmNamedView: useDeleteCrmNamedViewMock,
  useSaveCrmRowActionPin: useSaveCrmRowActionPinMock,
  useSaveCrmTenantDefault: useSaveCrmTenantDefaultMock,
  useSaveCrmViewSettings: useSaveCrmViewSettingsMock,
  useUpdateCrmNamedView: useUpdateCrmNamedViewMock,
}));

const routerPushMock = vi.fn();
const routerReplaceMock = vi.fn();
let mockSearch = "";
const routeListeners = new Set<() => void>();

function syncMockSearchFromRouterUrl(url: string) {
  const queryIndex = url.indexOf("?");
  mockSearch = queryIndex >= 0 ? url.slice(queryIndex + 1) : "";
  for (const listener of routeListeners) listener();
}

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/crm",
    useRouter: () => ({
      push: routerPushMock,
      replace: routerReplaceMock,
    }),
    useSearchParams: () => {
      const search = useSyncExternalStore(
        (listener) => {
          routeListeners.add(listener);
          return () => routeListeners.delete(listener);
        },
        () => mockSearch,
      );
      return new URLSearchParams(search);
    },
  };
});

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

/**
 * Compat shim for the AL-265 split: the operation shell imports
 * `isFailedProviderOutcomeStatus`, whose export lands with the server-side
 * refund work. Until then, mirror the spec'd failed provider-outcome
 * statuses; once the real export exists this mock passes it straight through.
 */
vi.mock("@asym/api/admin/contribution-operations", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fallbackIsFailedProviderOutcomeStatus = (status: string) =>
    status === "failed" ||
    status === "local_update_failed" ||
    status === "canceled" ||
    status === "requires_action";
  return {
    ...actual,
    isFailedProviderOutcomeStatus:
      typeof actual.isFailedProviderOutcomeStatus === "function"
        ? actual.isFailedProviderOutcomeStatus
        : fallbackIsFailedProviderOutcomeStatus,
  };
});

const DONOR_RECORD_ID = "record-donor-1";
const DONATION_ID = "00000000-0000-4000-8000-00000000d001";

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

const sharedGiftFields = {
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
  },
  paymentStatus: "completed",
  receiptStatus: "sent",
  crmPostStatus: "posted",
  refundState: "none",
  refundedAmountCents: 0,
  correctionState: "none",
};

const crmDonorDetail = {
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

/**
 * Canonical server-side detail for the gift these tests use: an offline gift
 * (no provider ids) with a posted staged gift and a completed payment, built
 * through the real read model so every derived field matches production.
 */
function buildServerDetail(donationId: string) {
  return buildContributionDetail({
    donation: {
      id: donationId,
      tenantId: "tenant-1",
      donorId: "donor-1",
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
      status: "posted",
      receiptStatus: "sent",
      crmPostStatus: "posted",
      reviewReason: null,
      twentyRecordId: null,
    },
  });
}

/**
 * The GET detail contract exactly as the server emits it for this viewer —
 * the same read model plus viewer projection the route uses, so tests cannot
 * pass against fabricated availability entries the server never produces.
 */
function contributionDetailPayloadFor(donationId: string) {
  return {
    requestId: "req-crm",
    contribution: projectContributionDetailForViewer(
      buildServerDetail(donationId),
      VIEWER_CAPABILITIES,
    ),
  };
}

/**
 * CRM inline actions computed by the same builder `buildCrmGiftHistoryRow`
 * uses, fed with the identical base availability the detail contract embeds.
 */
function inlineActionsFor(donationId: string) {
  return buildInlineContributionActions({
    availability: buildServerDetail(donationId).actionAvailability,
    providerPaymentIntentId: null,
    providerChargeId: null,
    viewerCapabilities: VIEWER_CAPABILITIES,
  });
}

const contributionDetailPayload = contributionDetailPayloadFor(DONATION_ID);

function staleCrmRetryInlineActionsFor(donationId: string) {
  return {
    nextBestActionType: "retry_staged_gift",
    entries: [
      {
        actionType: "retry_staged_gift" as const,
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low" as const,
      },
      ...inlineActionsFor(donationId).entries,
    ],
  };
}

function crmDonorDetailFor(donationId: string) {
  return {
    ...crmDonorDetail,
    giftHistory: [
      {
        ...crmDonorDetail.giftHistory[0]!,
        id: donationId,
        donationId,
        shared: { ...sharedGiftFields, donationId },
        inlineActions: inlineActionsFor(donationId),
      },
    ],
  };
}

let CrmPage: CrmPageComponent;
let fetchDescriptor: PropertyDescriptor | undefined;

function mockQuery(partial: Record<string, unknown>) {
  return {
    isError: false,
    isPending: false,
    isLoading: false,
    isFetching: false,
    data: undefined,
    error: null as Error | null,
    refetch: vi.fn().mockResolvedValue({}),
    ...partial,
  };
}

function installDom() {
  // Vitest owns the jsdom Window; its document getter cannot be replaced.
  document.body.replaceChildren();

  globalThis.Element.prototype.getAnimations ??= function getAnimations() {
    return [];
  };
  globalThis.requestAnimationFrame = (callback) =>
    window.setTimeout(callback, 0);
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

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }
  });

  beforeEach(() => {
    mockSearch = "";
    routerPushMock.mockImplementation((url: string) => {
      syncMockSearchFromRouterUrl(url);
    });
    routerReplaceMock.mockImplementation((url: string) => {
      syncMockSearchFromRouterUrl(url);
    });
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    installDom();

    useAdminCrmRecordsInfiniteGridMock.mockReturnValue({
      columnFilters: [],
      hasMore: false,
      isFetchingMore: false,
      isLoading: false,
      loadMore: vi.fn(),
      onFiltersChange: vi.fn(),
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onSortingChange: vi.fn(),
      rows: [crmGridRow],
      sorting: [],
      tableError: null,
    });
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetail }),
    );
    useCreateLinkedCrmNoteMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn().mockResolvedValue({}),
    });
    useCrmTablePreferencesMock.mockReturnValue(mockQuery({ data: undefined }));
    useSaveCrmRowActionPinMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
    useSaveCrmTenantDefaultMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
    useSaveCrmViewSettingsMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
    useCrmNamedViewsMock.mockReturnValue(mockQuery({ data: undefined }));
    useCreateCrmNamedViewMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
    useUpdateCrmNamedViewMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
    useDeleteCrmNamedViewMock.mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    });
  }, 90_000);

  it.each([
    { amountCents: 1, currencyCode: "USD", display: "$0.01" },
    { amountCents: 1234, currencyCode: "USD", display: "$12.34" },
    { amountCents: 7500, currencyCode: "USD", display: "$75.00" },
    { amountCents: 1234, currencyCode: "EUR", display: "€12.34" },
  ])(
    "shows a $amountCents-cent gift consistently in history and activity",
    async ({ amountCents, currencyCode, display }) => {
      mockSearch = `donor=${DONOR_RECORD_ID}`;
      useAdminCrmRecordDetailMock.mockReturnValue(
        mockQuery({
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
        <QueryProvider>
          <CrmPage />
        </QueryProvider>,
      );

      expect(
        await view.findByRole("button", {
          name: `Open gift detail for ${display} to Clean Water Initiative`,
        }),
      ).toBeTruthy();
      expect(view.getByText(`+${display}`)).toBeTruthy();
    },
  );

  it.each([0, null])(
    "does not show an activity amount when its cents value is %s",
    async (amountCents) => {
      mockSearch = `donor=${DONOR_RECORD_ID}`;
      useAdminCrmRecordDetailMock.mockReturnValue(
        mockQuery({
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
        <QueryProvider>
          <CrmPage />
        </QueryProvider>,
      );

      expect(await view.findByText("Call logged")).toBeTruthy();
      expect(view.queryByText(/^\+\$/)).toBeNull();
    },
  );

  it("treats fallback activity amounts as integer cents", async () => {
    const { DetailDrawer } =
      await import("../../../../../apps/admin/app/(app)/crm/detail-drawer");
    useAdminCrmRecordDetailMock.mockReturnValue(mockQuery({ data: undefined }));

    const view = render(
      <QueryProvider>
        <DetailDrawer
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
          onClose={vi.fn()}
          onOpenGift={vi.fn()}
        />
      </QueryProvider>,
    );

    expect(await view.findByText("$12.34")).toBeTruthy();
    // Its payment state is unknown, so it does not read as money received.
    expect(view.queryByText("+$12.34")).toBeNull();
  });

  it("opens the shared contribution detail for the same donation.id the Hub uses", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayload,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    const giftButton = await view.findByRole("button", {
      name: /open gift detail for \$250\.00/i,
    });
    fireEvent.click(giftButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/admin/contribution-operations/${DONATION_ID}`,
        { headers: { accept: "application/json" } },
      );
    });

    expect(routerPushMock).toHaveBeenCalledWith(
      `/crm?donor=${DONOR_RECORD_ID}&gift=${DONATION_ID}`,
      { scroll: false },
    );

    expect(await view.findByText("Clean Water Initiative")).toBeTruthy();
    expect(view.getAllByText("Alice Johnson").length).toBeGreaterThan(0);
  });

  it("smart close returns to the donor drawer with route state preserved", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayload,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    expect(routerPushMock.mock.calls.length).toBe(pushCallsBeforeClose);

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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayload,
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    // One server-computed next-best action per row (#270).
    expect(
      await view.findByRole("button", { name: "Resend receipt" }),
    ).toBeTruthy();

    const trigger = view.getByRole("button", { name: /^More actions for / });
    fireEvent.click(trigger);

    // Capability/state-filtered entries grouped by operation category.
    expect(await view.findByText("Correction")).toBeTruthy();
    expect(view.getByText("Receipt")).toBeTruthy();
    expect(view.getByText("Correct gift amount")).toBeTruthy();
    expect(view.getByText("Correct fund designation")).toBeTruthy();
    // Provider-touching actions require their direct capabilities even when
    // approval policy routes them through a request. Request-only staff never
    // receive refund or replay entries, blocked or otherwise.
    expect(view.queryByText("Refund")).toBeNull();
    expect(view.queryByText("Refund gift")).toBeNull();
    expect(view.queryByText("Replay provider webhook")).toBeNull();
    // Entries the server filtered out by capability never render.
    expect(view.queryByText("Approve and post gift")).toBeNull();
    expect(view.queryByText("Retry CRM posting")).toBeNull();
  });

  it("fails closed when stale inline data advertises CRM retry as available", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d010";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const staleDetail = crmDonorDetailFor(donationId);
    staleDetail.giftHistory[0]!.inlineActions =
      staleCrmRetryInlineActionsFor(donationId);
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: staleDetail }),
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => contributionDetailPayloadFor(donationId),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    expect(
      await view.findByRole("button", { name: "Resend receipt" }),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "CRM posting unavailable" }),
    ).toBeNull();

    fireEvent.click(view.getByRole("button", { name: /^More actions for / }));

    // Retired CRM posting can never run, so the menu does not offer it.
    expect(await view.findByText("Pin row action")).toBeTruthy();
    expect(view.queryByText(/CRM posting unavailable/)).toBeNull();
    expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
    ).toBe(false);

    fireEvent.click(await view.findByText("Pin row action"));
    expect(
      view.queryByRole("menuitemradio", {
        name: "CRM posting unavailable",
      }),
    ).toBeNull();
  });

  it("restores donor drawer deep links even when the donor is off the loaded grid", async () => {
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordsInfiniteGridMock.mockReturnValue({
      columnFilters: [],
      hasMore: false,
      isFetchingMore: false,
      isLoading: false,
      loadMore: vi.fn(),
      onFiltersChange: vi.fn(),
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onSortingChange: vi.fn(),
      rows: [],
      sorting: [],
      tableError: null,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayload,
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    expect(await view.findByText("Gift history")).toBeTruthy();
    expect(view.getAllByText("Alice Johnson").length).toBeGreaterThan(0);
    expect(
      await view.findByRole("button", {
        name: /open gift detail for \$250\.00/i,
      }),
    ).toBeTruthy();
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
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId),
        refetch: detailRefetch,
      }),
    );
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
      expect(detailRefetch).toHaveBeenCalled();
    });
    expect(view.queryByText("Updated just now")).toBeNull();

    await act(async () => {
      resolveDetailRefetch({ isError: false });
    });

    // The result stays in CRM — no navigation away.
    expect(await view.findByTestId("operation-result-panel")).toBeTruthy();
    expect(view.getByText(/audit event: audit-9/i)).toBeTruthy();
    expect(routerPushMock).not.toHaveBeenCalled();

    // Same shared operation contract as contribution detail.
    const actionCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/actions"),
    );
    const body = JSON.parse((actionCall![1] as RequestInit).body as string);
    expect(body).toMatchObject({
      actionType: "resend_receipt",
      contributionId: donationId,
      stagedGiftId: "staged-1",
      sourceSurface: "donor_crm_record",
      expectedRevision:
        contributionDetailPayloadFor(donationId).contribution.revision,
      payload: {},
    });
    expect(typeof body.idempotencyKey).toBe("string");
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
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId),
        refetch: detailRefetch,
      }),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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

    expect(await within(shell).findByText("Operation completed.")).toBeTruthy();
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
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
      (freshnessTimerCall![0] as () => void)();
    });
    expect(view.queryByText("Updated just now")).toBeNull();
    setTimeoutSpy.mockRestore();
  });

  it("opens and submits an inline correction request through the real detail contract", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
          return {
            ok: true,
            init,
            json: async () => ({
              result: {
                auditEventId: "audit-10",
                approvalStatus: "pending_approval",
                correctionRequestId: "req-1",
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: /^More actions for / }),
    );
    fireEvent.click(await view.findByText("Correct gift amount"));

    // The shell resolves availability from the projected GET contract; the
    // correction entry must exist there or the shell fails closed (#270).
    const shell = await view.findByTestId("contribution-operation-shell");
    const amountInput = await within(shell).findByLabelText("Amount (USD)");
    expect(
      within(shell).queryByText(/not available for the current gift/i),
    ).toBeNull();

    fireEvent.change(amountInput, { target: { value: "200" } });
    fireEvent.change(within(shell).getByLabelText("Reason"), {
      target: { value: "Donor reported the wrong amount" },
    });
    fireEvent.click(within(shell).getByRole("checkbox"));
    const submit = within(shell).getByRole("button", {
      name: "Correct gift amount",
    });
    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    // The correction request lands through the shared operation contract.
    expect(await view.findByTestId("operation-result-panel")).toBeTruthy();
    expect(
      view.getByText(/correction request submitted for approval/i),
    ).toBeTruthy();
    expect(view.getByText(/approval request: req-1/i)).toBeTruthy();

    const actionCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/actions"),
    );
    const body = JSON.parse((actionCall![1] as RequestInit).body as string);
    expect(body).toMatchObject({
      actionType: "amount_correction",
      contributionId: donationId,
      stagedGiftId: "staged-1",
      sourceSurface: "donor_crm_record",
      reason: "Donor reported the wrong amount",
      expectedRevision:
        contributionDetailPayloadFor(donationId).contribution.revision,
      payload: { amount: 20_000 },
    });
  });

  it("submits an inline correction through the projected detail contract", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00f";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    const detailRefetch = vi.fn().mockResolvedValue({});
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({
        data: crmDonorDetailFor(donationId),
        refetch: detailRefetch,
      }),
    );
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
          return {
            ok: true,
            init,
            json: async () => ({
              result: {
                auditEventId: "audit-10",
                approvalStatus: "pending_approval",
                correctionRequestId: "request-10",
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: /^More actions for / }),
    );
    fireEvent.click(await view.findByText("Correct gift amount"));

    const shell = await view.findByTestId("contribution-operation-shell");
    expect(
      within(shell).queryByText(/not available for the current gift/i),
    ).toBeNull();

    fireEvent.change(await within(shell).findByLabelText("Amount (USD)"), {
      target: { value: "200" },
    });
    fireEvent.change(within(shell).getByLabelText("Reason"), {
      target: { value: "Donor reported the wrong amount" },
    });
    fireEvent.click(within(shell).getByRole("checkbox"));
    const submit = within(shell).getByRole("button", {
      name: "Correct gift amount",
    });
    await waitFor(() => {
      expect(submit).toHaveProperty("disabled", false);
    });
    fireEvent.click(submit);

    expect(await view.findByTestId("operation-result-panel")).toBeTruthy();
    expect(
      view.getByText(/correction request submitted for approval/i),
    ).toBeTruthy();
    expect(routerPushMock).not.toHaveBeenCalled();

    const actionCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/actions"),
    );
    const body = JSON.parse((actionCall![1] as RequestInit).body as string);
    expect(body).toMatchObject({
      actionType: "amount_correction",
      contributionId: donationId,
      stagedGiftId: "staged-1",
      sourceSurface: "donor_crm_record",
      reason: "Donor reported the wrong amount",
      expectedRevision:
        contributionDetailPayloadFor(donationId).contribution.revision,
      payload: { amount: 20_000 },
    });
    expect(detailRefetch).toHaveBeenCalled();
  });

  it("opens the full contribution detail from the result panel without leaving CRM", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00c";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/actions")) {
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    expect(await view.findByText("Contribution details")).toBeTruthy();

    // The only navigation is the CRM gift deep link — never a route away.
    expect(routerPushMock).toHaveBeenCalledTimes(1);
    expect(routerPushMock).toHaveBeenCalledWith(
      `/crm?donor=${DONOR_RECORD_ID}&gift=${donationId}`,
      { scroll: false },
    );
    for (const [route] of routerPushMock.mock.calls) {
      expect(String(route)).toMatch(/^\/crm(\?|$)/);
    }
  });

  it("returns focus to the triggering row action when the operation shell closes", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00d";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: { actionId: "amount_correction", schemaVersion: 1 },
          tenantDefault: null,
        },
      }),
    );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    // The pin replaces the system next-best (Send receipt) as the row action.
    expect(
      await view.findByRole("button", { name: /correct gift amount/i }),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: /^(re)?send receipt$/i }),
    ).toBeNull();
  });

  it("falls back from a blocked pin to the tenant default with explanation", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d005";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          // The fixture's refund entry is blocked for this gift.
          user: { actionId: "refund", schemaVersion: 1 },
          tenantDefault: { actionId: "fund_correction", schemaVersion: 1 },
        },
      }),
    );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    expect(
      await view.findByRole("button", { name: /correct fund designation/i }),
    ).toBeTruthy();
    // The fallback is explained, never silent (#271).
    expect(view.getByRole("note").textContent).toMatch(
      /pinned action .* isn't available to you/i,
    );
  });

  it("pins a row action by stable operation id from the menu", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d006";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    const pinMutate = vi.fn();
    useSaveCrmRowActionPinMock.mockReturnValue({
      isPending: false,
      mutate: pinMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    const base = crmDonorDetailFor(giftA).giftHistory[0]!;
    useAdminCrmRecordDetailMock.mockReturnValue(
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
    useCrmTablePreferencesMock.mockReturnValue(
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(giftA),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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

  it("previews a scoped reset before applying it", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d009";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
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
    const viewSettingsMutate = vi.fn();
    useSaveCrmViewSettingsMock.mockReturnValue({
      isPending: false,
      mutate: viewSettingsMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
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
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });
    fireEvent.click(trigger);

    // The rest of the menu renders; the tenant-default section does not.
    expect(await view.findByText("Reset view settings")).toBeTruthy();
    expect(
      view.queryByText(/set current settings as organization default/i),
    ).toBeNull();
    expect(view.queryByText("Organization default")).toBeNull();
  });

  it("saves the current resolved settings as the tenant default after confirming", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00d";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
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
    const tenantDefaultMutate = vi.fn();
    useSaveCrmTenantDefaultMock.mockReturnValue({
      isPending: false,
      mutate: tenantDefaultMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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

  it("publishes the effective (tenant-default) pin when the user record has no pin of its own", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00e";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    // A user preference record that exists (they saved columns) but pins no
    // action of its own (actionId: null). The resolver falls that row through
    // to the tenant default, so the row visibly shows the tenant pin — and
    // "Set current settings as tenant default" must republish that same pin,
    // not clear the tenant-wide default.
    useCrmTablePreferencesMock.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: {
            actionId: null,
            schemaVersion: 1,
            settings: null,
          },
          tenantDefault: { actionId: "fund_correction", schemaVersion: 1 },
          canManageTenantDefaults: true,
        },
      }),
    );
    const tenantDefaultMutate = vi.fn();
    useSaveCrmTenantDefaultMock.mockReturnValue({
      isPending: false,
      mutate: tenantDefaultMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
    );

    const trigger = await view.findByRole("button", {
      name: "Gift history view settings",
    });
    fireEvent.click(trigger);
    fireEvent.click(
      await view.findByText(/set current settings as organization default/i),
    );

    const confirm = await view.findByTestId("tenant-default-confirm");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Set organization default" }),
    );

    await waitFor(() => {
      expect(tenantDefaultMutate).toHaveBeenCalledWith(
        expect.objectContaining({ pinnedActionId: "fund_correction" }),
        expect.anything(),
      );
    });
  });

  it("disables the tenant-default confirm button while the publish is pending", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00f";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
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
    const tenantDefaultMutate = vi.fn();
    // A publish is already in flight: the confirm button must not fire a
    // second tenant-wide write.
    useSaveCrmTenantDefaultMock.mockReturnValue({
      isPending: true,
      mutate: tenantDefaultMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false);
    expect(confirmButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirmButton);
    expect(tenantDefaultMutate).not.toHaveBeenCalled();
  });

  it("applies the default named view automatically when no working preference exists", async () => {
    const donationId = "00000000-0000-4000-8000-00000000d00a";
    mockSearch = `donor=${DONOR_RECORD_ID}`;
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
      mockQuery({
        data: {
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: null,
          tenantDefault: null,
        },
      }),
    );
    useCrmNamedViewsMock.mockReturnValue(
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
    const viewSettingsMutate = vi.fn();
    useSaveCrmViewSettingsMock.mockReturnValue({
      isPending: false,
      mutate: viewSettingsMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
    useAdminCrmRecordDetailMock.mockReturnValue(
      mockQuery({ data: crmDonorDetailFor(donationId) }),
    );
    useCrmTablePreferencesMock.mockReturnValue(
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
    useCrmNamedViewsMock.mockReturnValue(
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
    const deleteMutate = vi.fn();
    useDeleteCrmNamedViewMock.mockReturnValue({
      isPending: false,
      mutate: deleteMutate,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => contributionDetailPayloadFor(donationId),
      }),
    });

    const view = render(
      <QueryProvider>
        <CrmPage />
      </QueryProvider>,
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
