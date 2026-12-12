/** @vitest-environment jsdom */
/** @vitest-environment-options {"url": "http://localhost/"} */

import { readFileSync } from "node:fs";
// jsdom's global URL rewrites file: bases; Node's own URL keeps a real
// file: URL for readFileSync on Windows.
import { URL as NodeURL, fileURLToPath } from "node:url";

import { QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import { filterSharedContributions } from "../../../../../packages/api/src/admin/contribution-shared";

import type { Contribution } from "../../../../../apps/admin/app/(app)/contributions/types";
import type { ReactNode } from "react";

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

type ContributionsPageComponent =
  typeof import("../../../../../apps/admin/app/(app)/contributions/page-client").default;
type InvalidateContributionOperationQueries =
  typeof import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-query").invalidateContributionOperationQueries;
type ContributionsDataModule =
  typeof import("../../../../../apps/admin/app/(app)/contributions/data");
type UseAdminContributionsModule =
  typeof import("../../../../../apps/admin/app/(app)/contributions/use-admin-contributions");
type DatabaseHooksModule = typeof import("@asym/database/hooks");

const repoRoot = new NodeURL("../../../../../", import.meta.url);

const useAdminContributionsMock = vi.fn();
const useMissionControlNeedsAttentionMock = vi.fn();
const useOrganizationFundGiftsMock = vi.fn();
const ADMIN_CONTRIBUTIONS_QUERY_KEY_VALUE = ["admin", "contributions"] as const;
const MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY_VALUE = [
  "admin",
  "mission-control",
  "needs-attention",
] as const;
const ADMIN_CRM_RECORD_DETAIL_QUERY_KEY_VALUE = [
  "admin",
  "crm",
  "records",
  "detail",
] as const;
const ADMIN_CRM_RECORDS_QUERY_KEY_VALUE = ["admin", "crm", "records"] as const;

vi.mock("@asym/database/hooks", () => ({
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY: ADMIN_CRM_RECORD_DETAIL_QUERY_KEY_VALUE,
  ADMIN_CRM_RECORDS_QUERY_KEY: ADMIN_CRM_RECORDS_QUERY_KEY_VALUE,
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY:
    MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY_VALUE,
  useMissionControlNeedsAttention: useMissionControlNeedsAttentionMock,
  useOrganizationFundGifts: useOrganizationFundGiftsMock,
}));

const routerPushMock = vi.fn();
const routerReplaceMock = vi.fn();
let mockSearch = "";
const routeListeners = new Set<() => void>();

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/contributions",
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

vi.mock(
  "../../../../../apps/admin/app/(app)/contributions/use-admin-contributions",
  async () => {
    const dataModule =
      await import("../../../../../apps/admin/app/(app)/contributions/data");

    return {
      ADMIN_CONTRIBUTIONS_QUERY_KEY: ADMIN_CONTRIBUTIONS_QUERY_KEY_VALUE,
      loadMockAdminContributions: () =>
        dataModule.mockContributions.map((contribution) => ({
          ...contribution,
        })),
      useAdminContributions: useAdminContributionsMock,
    };
  },
);

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

/**
 * Compat shim for the AL-265 split: the operation shell (mounted by the
 * detail overlay for refunds) imports `isFailedProviderOutcomeStatus`, whose
 * export lands with the server-side refund work. Until then, mirror the
 * spec'd failed provider-outcome statuses; once the real export exists this
 * mock passes it straight through.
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

vi.mock("@asym/ui/components/boneyard-skeleton", () => ({
  BoneyardSkeleton: ({
    children,
    fallback,
    loading,
    name,
  }: {
    children: ReactNode;
    fallback?: ReactNode;
    loading?: boolean;
    name?: string;
  }) => (
    <div data-boneyard={name} data-testid={`boneyard-${name ?? "unnamed"}`}>
      {loading ? fallback : children}
    </div>
  ),
}));

let ContributionsPage: ContributionsPageComponent;
let ADMIN_CONTRIBUTIONS_QUERY_KEY: UseAdminContributionsModule["ADMIN_CONTRIBUTIONS_QUERY_KEY"];
let MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: DatabaseHooksModule["MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY"];
let boneyardContributionsFixture: ContributionsDataModule["boneyardContributionsFixture"];
let fetchDescriptor: PropertyDescriptor | undefined;
let loadMockAdminContributions: UseAdminContributionsModule["loadMockAdminContributions"];
let mockContributions: ContributionsDataModule["mockContributions"];
let windowConfirmDescriptor: PropertyDescriptor | undefined;
let invalidateContributionOperationQueries: InvalidateContributionOperationQueries;

function makeDetailPayload(donationId: string, donorName: string) {
  return {
    requestId: "req-page",
    contribution: {
      ...fullContributionDetail(donationId),
      id: donationId,
      revision: "2026-05-26T00:00:00.000Z#0",
      shared: {
        donationId,
        amountCents: 10000,
        currencyCode: "USD",
        giftDate: "2026-05-26T00:00:00.000Z",
        donorId: "donor_1",
        donorName,
        designationSummary: {
          fundId: "fund_1",
          fundName: "General Fund",
          missionaryId: null,
          missionaryName: null,
          lineCount: 1,
        },
        paymentStatus: "completed",
        receiptStatus: "pending",
        crmPostStatus: null,
        refundState: "none",
        refundedAmountCents: 0,
        correctionState: "none",
        recurringLinkState: "none",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: donorName,
        email: "donor@example.com",
        phoneNumbers: [],
        location: null,
        organization: null,
      },
      gift: {
        date: "2026-05-26T00:00:00.000Z",
        createdAt: "2026-05-26T00:00:00.000Z",
        updatedAt: "2026-05-26T00:00:00.000Z",
        source: "online",
        campaignId: null,
        pledgeId: null,
      },
      amount: {
        value: 10000,
        gross: 10000,
        net: null,
        fee: null,
        taxDeductible: null,
        currency: "USD",
      },
      payment: {
        type: "one_time",
        method: "card",
        status: "completed",
        lastFour: null,
        stripe: {
          paymentIntentId: null,
          chargeId: null,
          refundIds: [],
          replayContext: null,
        },
      },
      receipt: { status: "pending", statementStatus: null },
      refund: { status: "none", amount: 0, refundedAt: null },
      recurring: {
        isRecurring: false,
        interval: null,
        pledgeId: null,
        agreement: null,
        providerRecurrenceWithoutAgreement: false,
      },
      stagedGift: null,
      crm: {
        postStatus: null,
        twentyRecordId: null,
        parent: { status: null, twentyRecordId: null, lastError: null },
        designationRecords: [],
        failedScopes: [],
        adapterLimitation: null,
      },
      auditEvents: [],
      corrections: [],
      // Original donation truth — the refund shell derives its figures from
      // this basis, never the adjusted effective amount (#265).
      original: {
        amountCents: 10000,
        fundId: "fund_1",
        missionaryId: null,
        paymentStatus: "completed",
      },
      tasks: [],
      batches: [],
      donorVisible: {
        status: "Succeeded",
        historyUpdatedImmediately: true,
        amount: 10000,
        currency: "USD",
      },
    },
  };
}

function makeReceiptActionablePayload(donationId: string, donorName: string) {
  const base = makeDetailPayload(donationId, donorName);
  return {
    requestId: base.requestId,
    contribution: {
      ...base.contribution,
      actionAvailability: [
        {
          actionType: "resend_receipt" as const,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "low" as const,
        },
      ],
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "pending",
        crmPostStatus: null,
        reviewReason: null,
        twentyRecordId: null,
      },
    },
  };
}

function makeHubContribution(input: {
  id: string;
  donorName: string;
  status?: Contribution["status"];
  type?: Contribution["type"];
  shared?: Partial<Contribution["shared"]>;
}): Contribution {
  const status = input.status ?? "completed";
  return {
    shared: {
      donationId: input.id,
      amountCents: 10000,
      currencyCode: "USD",
      giftDate: "2026-05-30T00:00:00.000Z",
      donorId: `donor_${input.id}`,
      donorName: input.donorName,
      designationSummary: {
        fundId: "fund_1",
        fundName: "General Fund",
        missionaryId: null,
        missionaryName: null,
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "pending",
      crmPostStatus: null,
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "none",
      recurringLinkState: "none",
      ...input.shared,
    },
    id: input.id,
    donorId: `donor_${input.id}`,
    donorName: input.donorName,
    donorEmail: `${input.id}@example.com`,
    donorAvatar: null,
    donorType: null,
    donorPhone: null,
    donorLocation: null,
    organizationName: null,
    amount: 10000,
    amountGross: 10000,
    amountNet: null,
    amountFee: null,
    amountTaxDeductible: null,
    currency: "USD",
    date: "2026-05-30T00:00:00.000Z",
    contributionDate: "2026-05-30T00:00:00.000Z",
    createdAt: "2026-05-30T00:00:00.000Z",
    updatedAt: "2026-05-30T00:00:00.000Z",
    settlementDate: null,
    depositDate: null,
    status,
    subStatus: null,
    type: input.type ?? "One-time",
    paymentMethod: "Credit Card",
    source: "Online",
    fundId: "fund_1",
    fundCode: "GENERAL",
    fundName: "General Fund",
    missionaryId: null,
    missionaryName: null,
    campaignId: null,
    receiptStatus: "pending",
    receiptSent: false,
    receiptSentAt: null,
    stagedGiftId: null,
    stagedGiftStatus: null,
    stagedGiftReviewReason: null,
    crmPostStatus: null,
    annualStatementEligible: true,
    entryMethod: "api",
    reconciliationStatus: "unreconciled",
    transactionId: `pi_${input.id}`,
    externalTransactionId: null,
    processorTransactionId: `pi_${input.id}`,
    notes: null,
    notesPreview: null,
    isAnonymous: false,
  };
}

function getFilterChipTrigger(label: string): HTMLElement {
  // Scope to the grid toolbar: column headers carry sort buttons that share
  // the filter titles (e.g. "Status").
  const toolbar = document.querySelector<HTMLElement>(
    '[data-slot="data-grid-panel-toolbar"]',
  );
  if (!toolbar) {
    throw new Error("Contributions grid toolbar was not rendered");
  }
  const body = within(toolbar);
  const trigger = body.queryByRole("button", { name: label, exact: true });
  if (trigger) {
    return trigger;
  }
  // Shared CRM/Hub chips live behind the toolbar's "More filters" toggle.
  const moreFilters = body.getByRole("button", { name: /more filters/i });
  if (moreFilters.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(moreFilters);
  }
  return body.getByRole("button", { name: label, exact: true });
}

/**
 * Opens a toolbar filter popover (ReUI DataGridColumnFilter) and returns it,
 * so option clicks stay scoped to the requested filter. The popover is a
 * dialog named after its filter.
 */
async function openFilterChip(label: string): Promise<HTMLElement> {
  const trigger = getFilterChipTrigger(label);
  if (trigger.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(trigger);
  }
  return within(document.body).findByRole("dialog", {
    name: `Filter by ${label}`,
  });
}

async function toggleChipOption(popup: HTMLElement, optionName: RegExp) {
  const option = await within(popup).findByRole("button", {
    name: optionName,
  });
  fireEvent.click(option);
}

function mockQuery(partial: Record<string, unknown>) {
  return {
    isError: false,
    isPending: false,
    data: undefined,
    error: null as Error | null,
    refetch: vi.fn().mockResolvedValue({}),
    ...partial,
  };
}

function fundGiftsState(partial: Record<string, unknown>) {
  return {
    gifts: null,
    isError: false,
    isLoading: false,
    errorStatus: null,
    onRefresh: vi.fn(),
    ...partial,
  };
}

function renderContributionsPage(
  props: { canChooseOrganizationFunds?: boolean } = {},
) {
  return render(
    <QueryProvider>
      <ContributionsPage {...props} />
    </QueryProvider>,
  );
}

function installDom() {
  // Vitest owns the jsdom Window; its document getter cannot be replaced.
  document.body.replaceChildren();

  globalThis.Element.prototype.getAnimations ??= function getAnimations() {
    return [];
  };
  // cmdk (filter chip command lists) scrolls the selected item into view.
  globalThis.Element.prototype.scrollIntoView ??= function scrollIntoView() {};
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

  windowConfirmDescriptor =
    typeof window === "undefined"
      ? undefined
      : Object.getOwnPropertyDescriptor(window, "confirm");
}

async function loadEnvSensitiveModules() {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

  const useAdminContributionsModule =
    await import("../../../../../apps/admin/app/(app)/contributions/use-admin-contributions");
  const databaseHooksModule = await import("@asym/database/hooks");
  const dataModule =
    await import("../../../../../apps/admin/app/(app)/contributions/data");
  const pageClientModule =
    await import("../../../../../apps/admin/app/(app)/contributions/page-client");

  ContributionsPage = pageClientModule.default;
  invalidateContributionOperationQueries = (
    await import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-query")
  ).invalidateContributionOperationQueries;
  boneyardContributionsFixture = dataModule.boneyardContributionsFixture;
  mockContributions = dataModule.mockContributions;
  loadMockAdminContributions =
    useAdminContributionsModule.loadMockAdminContributions;
  ADMIN_CONTRIBUTIONS_QUERY_KEY =
    useAdminContributionsModule.ADMIN_CONTRIBUTIONS_QUERY_KEY;
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY =
    databaseHooksModule.MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY;
}

describe("apps/admin/app/(app)/contributions/page-client", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }
    if (typeof window !== "undefined") {
      if (windowConfirmDescriptor) {
        Object.defineProperty(window, "confirm", windowConfirmDescriptor);
      } else {
        Reflect.deleteProperty(window, "confirm");
      }
    }
  });

  beforeEach(async () => {
    delete process.env.NEXT_PUBLIC_ADMIN_CONTRIBUTIONS_USE_MOCK;
    mockSearch = "";
    const navigate = (url: string) => {
      mockSearch = url.split("?")[1] ?? "";
      for (const listener of routeListeners) listener();
    };
    routerPushMock.mockImplementation(navigate);
    routerReplaceMock.mockImplementation(navigate);
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    installDom();
    await loadEnvSensitiveModules();

    useAdminContributionsMock.mockReset();
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: [],
        error: null,
      }),
    );
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: { groups: [], items: [] },
        isError: false,
        isPending: false,
      }),
    );
    useOrganizationFundGiftsMock.mockReset();
    useOrganizationFundGiftsMock.mockReturnValue(fundGiftsState({}));
  }, 90_000);

  it("exports a client component (function) that renders the contributions UI", () => {
    expect(typeof ContributionsPage).toBe("function");
  });

  it("renders contributions shell with empty data", async () => {
    const view = renderContributionsPage();

    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Contributions" })).toBeTruthy();
    });

    expect(view.getByTestId("mc-contributions-live")).toBeTruthy();
    // Unfiltered and empty: nothing has arrived yet (filtered results that
    // match nothing still say "No contributions found").
    expect(view.getByText("No contributions yet")).toBeTruthy();
  });

  it("omits offline gift entry and the inactive Export action (AL-2681)", async () => {
    const view = renderContributionsPage({ canChooseOrganizationFunds: true });

    await view.findByRole("heading", { name: "Contributions" });
    expect(
      view.queryByRole("button", { name: /Enter offline gift/i }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: "Export" })).toBeNull();
  });

  it("says Needs attention could not load instead of hiding the panel", async () => {
    const refetch = vi.fn().mockResolvedValue({});
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({ data: undefined, isError: true, refetch }),
    );

    const view = renderContributionsPage();

    const note = await view.findByText(
      "Couldn't check Needs attention; open issues may be missing.",
    );
    const alert = note.closest('[role="alert"]') as HTMLElement;
    expect(alert).toBeTruthy();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a working Needs attention check with nothing open quiet", async () => {
    const view = renderContributionsPage();

    await view.findByText("No contributions yet");
    expect(view.queryByText(/couldn't check needs attention/i)).toBeNull();
  });

  it("shows only the gifts load error when both queries fail", async () => {
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: true,
        data: undefined,
        error: new Error("Network down"),
      }),
    );
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({ data: undefined, isError: true }),
    );

    const view = renderContributionsPage();

    await view.findByText("Network down");
    expect(view.queryByText(/couldn't check needs attention/i)).toBeNull();
  });

  it("shows load failed and retry when the query is in error state", () => {
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: true,
        isPending: false,
        data: undefined,
        error: new Error("Upstream unavailable"),
      }),
    );

    const view = renderContributionsPage();

    expect(
      view.getByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeTruthy();
    expect(view.getByText("Upstream unavailable")).toBeTruthy();
    expect(view.getByRole("button", { name: /retry/i })).toBeTruthy();
    expect(view.queryByText("Sarah Mitchell")).toBeNull();
  });

  it.each(["Failed to load contributions.", "Could not load contributions."])(
    "gives a next step instead of echoing the generic failure %j",
    (message) => {
      useAdminContributionsMock.mockReturnValue(
        mockQuery({
          isError: true,
          isPending: false,
          data: undefined,
          error: new Error(message),
        }),
      );

      const view = renderContributionsPage();

      expect(
        view.getByRole("heading", { name: "Couldn't load contributions" }),
      ).toBeTruthy();
      // The cause is unknown (a 500, a failed query), so the copy does not
      // blame the connection.
      expect(
        view.getByText(
          "Something went wrong while loading. Retry, or try again in a few minutes.",
        ),
      ).toBeTruthy();
      expect(view.queryByText(/check your connection/i)).toBeNull();
      expect(view.queryByText(message)).toBeNull();
      expect(view.getByRole("button", { name: /retry/i })).toBeTruthy();
    },
  );

  it("points to the connection only when the request never reached the server", () => {
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: true,
        isPending: false,
        data: undefined,
        error: new Error("Failed to fetch"),
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByText("Check your connection, then retry.")).toBeTruthy();
    expect(view.queryByText("Failed to fetch")).toBeNull();
  });

  it("renders contribution rows when the query succeeds", () => {
    const rows = boneyardContributionsFixture;
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: rows,
        error: null,
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByText(rows[0]!.donorName!)).toBeTruthy();
    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();
  });

  it("shows the newest gifts while older pages load and says the totals are partial", () => {
    const rows = boneyardContributionsFixture;
    useAdminContributionsMock.mockReturnValue(
      mockQuery({ data: rows, isLoadingOlder: true }),
    );

    const view = renderContributionsPage();

    expect(view.getByText(rows[0]!.donorName!)).toBeTruthy();
    expect(view.getByText(/loading all gifts/i)).toBeTruthy();
  });

  it("keeps the newest gifts on screen when older pages fail, with a retry for them", () => {
    const rows = boneyardContributionsFixture;
    const onRetry = vi.fn();
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        data: rows,
        loadIssue: { kind: "older", message: "Gateway timeout", onRetry },
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByTestId("mc-contributions-live")).toBeTruthy();
    expect(view.getByText(rows[0]!.donorName!)).toBeTruthy();
    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();
    const alert = view
      .getByText(/couldn.t load older gifts/i)
      .closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(alert).getByRole("button", { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders Needs Attention groups from Mission Control task state", () => {
    const rows = boneyardContributionsFixture;
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: rows,
        error: null,
      }),
    );
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: {
          groups: [
            {
              key: "critical:donor_notification_failed",
              title: "Donor notification",
              urgency: "critical",
              count: 1,
              items: [
                {
                  id: "attention_1",
                  taskId: "task_1",
                  issueType: "donor_notification_failed",
                  issueLabel: "Donor notification",
                  urgency: "critical",
                  status: "open",
                  summary: "Donor correction email failed",
                  contributionId: rows[0]!.id,
                  donorId: rows[0]!.donorId,
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
        },
        isError: false,
        isPending: false,
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByText("Needs attention")).toBeTruthy();
    expect(view.getByText("Donor notification")).toBeTruthy();
    expect(view.getByText("Donor correction email failed")).toBeTruthy();
  });

  it("leaves retired-kind filtering to the server, with no browser copy", () => {
    // listContributionNeedsAttention drops retired kinds (CRM posting) at
    // the source; the hub and Home show the groups as sent.
    for (const path of [
      "apps/admin/app/(app)/contributions/page-client.tsx",
      "apps/admin/features/mission-control/components/tiles/needs-attention-summary.tsx",
    ]) {
      const source = readFileSync(
        fileURLToPath(new NodeURL(path, repoRoot)),
        "utf8",
      );
      expect(source).not.toContain("crm_post_failed");
      expect(source).not.toContain("retired-attention");
    }
  });

  it("opens with the grid filtered to one needs-attention kind from an ?attention= link", () => {
    mockSearch = "attention=critical%3Adonor_notification_failed";
    const rows = boneyardContributionsFixture;
    useAdminContributionsMock.mockReturnValue(
      mockQuery({ isError: false, isPending: false, data: rows, error: null }),
    );
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: {
          groups: [
            {
              key: "critical:donor_notification_failed",
              title: "Donor notification",
              urgency: "critical",
              count: 1,
              items: [
                {
                  id: "attention_1",
                  taskId: "task_1",
                  issueType: "donor_notification_failed",
                  issueLabel: "Donor notification",
                  urgency: "critical",
                  status: "open",
                  summary: "Donor correction email failed",
                  contributionId: rows[0]!.id,
                  donorId: rows[0]!.donorId,
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
        },
        isError: false,
        isPending: false,
      }),
    );

    const view = renderContributionsPage();

    // Home's link lands on the filtered grid: More filters is open with the
    // Needs attention chip applied, and only the flagged gift is listed.
    const group = view.getByRole("group", { name: "More filters" });
    expect(within(group).getByText("Needs attention")).toBeTruthy();
    const grid = view.getByRole("table");
    expect(within(grid).getAllByRole("row")).toHaveLength(2);
  });

  it("loads contribution detail when an attention item is outside the current table rows", async () => {
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: [],
        error: null,
      }),
    );
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: {
          groups: [
            {
              key: "critical:receipt_failed",
              title: "Receipt",
              urgency: "high",
              count: 1,
              items: [
                {
                  id: "attention_1",
                  taskId: "task_1",
                  issueType: "receipt_failed",
                  issueLabel: "Receipt",
                  urgency: "high",
                  status: "open",
                  summary: "Receipt email failed",
                  contributionId: "00000000-0000-4000-8000-000000000123",
                  donorId: "donor_1",
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
        },
        isError: false,
        isPending: false,
      }),
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        requestId: "req-page",
        contribution: {
          ...fullContributionDetail("00000000-0000-4000-8000-000000000123"),
          id: "00000000-0000-4000-8000-000000000123",
          shared: {
            donationId: "00000000-0000-4000-8000-000000000123",
            amountCents: 10000,
            currencyCode: "USD",
            giftDate: "2026-05-26T00:00:00.000Z",
            donorId: "donor_1",
            donorName: "Remote Donor",
            designationSummary: {
              fundId: "fund_1",
              fundName: "General Fund",
              missionaryId: null,
              missionaryName: null,
              lineCount: 1,
            },
            paymentStatus: "completed",
            receiptStatus: "pending",
            crmPostStatus: "failed",
            refundState: "none",
            refundedAmountCents: 0,
            correctionState: "none",
            recurringLinkState: "none",
          },
          donor: {
            id: "donor_1",
            profileId: "profile_1",
            name: "Remote Donor",
            email: "remote@example.com",
            phoneNumbers: [],
            location: null,
            organization: null,
          },
          gift: {
            date: "2026-05-26T00:00:00.000Z",
            createdAt: "2026-05-26T00:00:00.000Z",
            updatedAt: "2026-05-26T00:00:00.000Z",
            source: "online",
            campaignId: null,
            pledgeId: null,
          },
          amount: {
            value: 10000,
            gross: 10000,
            net: null,
            fee: null,
            taxDeductible: null,
            currency: "USD",
          },
          payment: {
            type: "one_time",
            method: "card",
            status: "completed",
            lastFour: null,
            stripe: {
              paymentIntentId: "pi_123",
              chargeId: "ch_123",
              refundIds: [],
              replayContext: null,
            },
          },
          designation: {
            fundId: "fund_1",
            fundName: "General Fund",
            missionaryId: null,
            missionaryName: null,
            projectId: null,
          },
          receipt: {
            status: "pending",
            statementStatus: null,
          },
          refund: {
            status: "none",
            amount: 0,
            refundedAt: null,
          },
          recurring: {
            isRecurring: false,
            interval: null,
            pledgeId: null,
            agreement: null,
            providerRecurrenceWithoutAgreement: false,
          },
          stagedGift: null,
          crm: {
            postStatus: "failed",
            twentyRecordId: null,
            parent: {
              status: "failed",
              twentyRecordId: null,
              lastError: "Twenty rejected the gift record.",
            },
            designationRecords: [],
            failedScopes: [{ scope: "parent" }],
            adapterLimitation: null,
          },
          auditEvents: [],
          corrections: [],
          tasks: [],
          batches: [],
          donorVisible: {
            status: "Succeeded",
            historyUpdatedImmediately: true,
            amount: 10000,
            currency: "USD",
          },
        },
      }),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    fireEvent.click(view.getByRole("button", { name: /open contribution/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-operations/00000000-0000-4000-8000-000000000123",
        { headers: { accept: "application/json" } },
      );
    });
    expect(await view.findByText("Remote Donor")).toBeTruthy();
    expect(routerPushMock).toHaveBeenCalledWith(
      "/contributions?gift=00000000-0000-4000-8000-000000000123",
      { scroll: false },
    );
  });

  it("opens the shared detail overlay from a ?gift= deep link without any row click", async () => {
    mockSearch = "gift=00000000-0000-4000-8000-000000000124";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        requestId: "req-page",
        contribution: {
          ...fullContributionDetail("00000000-0000-4000-8000-000000000124"),
          id: "00000000-0000-4000-8000-000000000124",
          shared: {
            donationId: "00000000-0000-4000-8000-000000000124",
            amountCents: 10000,
            currencyCode: "USD",
            giftDate: "2026-05-26T00:00:00.000Z",
            donorId: "donor_1",
            donorName: "Deep Link Donor",
            designationSummary: {
              fundId: "fund_1",
              fundName: "General Fund",
              missionaryId: null,
              missionaryName: null,
              lineCount: 1,
            },
            paymentStatus: "completed",
            receiptStatus: "pending",
            crmPostStatus: null,
            refundState: "none",
            refundedAmountCents: 0,
            correctionState: "none",
            recurringLinkState: "none",
          },
          donor: {
            id: "donor_1",
            profileId: null,
            name: "Deep Link Donor",
            email: "deep@example.com",
            phoneNumbers: [],
            location: null,
            organization: null,
          },
          gift: {
            date: "2026-05-26T00:00:00.000Z",
            createdAt: "2026-05-26T00:00:00.000Z",
            updatedAt: "2026-05-26T00:00:00.000Z",
            source: "online",
            campaignId: null,
            pledgeId: null,
          },
          amount: {
            value: 10000,
            gross: 10000,
            net: null,
            fee: null,
            taxDeductible: null,
            currency: "USD",
          },
          payment: {
            type: "one_time",
            method: "card",
            status: "completed",
            lastFour: null,
            stripe: {
              paymentIntentId: null,
              chargeId: null,
              refundIds: [],
              replayContext: null,
            },
          },
          designation: {
            fundId: "fund_1",
            fundName: "General Fund",
            missionaryId: null,
            missionaryName: null,
            projectId: null,
          },
          receipt: { status: "pending", statementStatus: null },
          refund: { status: "none", amount: 0, refundedAt: null },
          recurring: {
            isRecurring: false,
            interval: null,
            pledgeId: null,
            agreement: null,
            providerRecurrenceWithoutAgreement: false,
          },
          stagedGift: null,
          crm: {
            postStatus: null,
            twentyRecordId: null,
            parent: { status: null, twentyRecordId: null, lastError: null },
            designationRecords: [],
            failedScopes: [],
            adapterLimitation: null,
          },
          auditEvents: [],
          corrections: [],
          tasks: [],
          batches: [],
          donorVisible: {
            status: "Succeeded",
            historyUpdatedImmediately: true,
            amount: 10000,
            currency: "USD",
          },
        },
      }),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    expect(await view.findByText("Deep Link Donor")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/contribution-operations/00000000-0000-4000-8000-000000000124",
      { headers: { accept: "application/json" } },
    );
  });

  it("opens the shared refund operation shell from the Hub detail overlay", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012a";
    mockSearch = `gift=${donationId}`;
    const detailPayload = makeDetailPayload(donationId, "Refund Donor");
    const refundableDetail = {
      requestId: "req-page",
      contribution: {
        ...detailPayload.contribution,
        revision: "2026-05-26T00:00:00.000Z#0",
        actionAvailability: [
          {
            actionType: "refund",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "high",
          },
        ],
      },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => refundableDetail,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    // The Hub entry point renders enabled when refund is available.
    const refundButton = await view.findByRole("button", {
      name: /refund gift/i,
    });
    expect(refundButton).toHaveProperty("disabled", false);
    fireEvent.click(refundButton);

    // The existing reusable operation shell opens with refund context rows.
    const shell = await view.findByTestId("contribution-operation-shell");
    expect(
      within(shell).getByRole("heading", { name: "Refund gift" }),
    ).toBeTruthy();
    expect(await within(shell).findByText("Remaining refundable")).toBeTruthy();
    // Current amount and remaining refundable both show the $100.00 gift.
    expect(within(shell).getAllByText("$100.00").length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("shows the approver what a pending correction changes, from the request itself", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012e";
    const summary =
      "Amount correction $100.00 → $150.00 awaiting approval (requested by Joel Ramirez).";
    mockSearch = `gift=${donationId}`;
    const detailPayload = makeDetailPayload(donationId, "Correction Donor");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        requestId: "req-page",
        contribution: {
          ...detailPayload.contribution,
          correctionRequests: [
            {
              id: "request_1",
              actionType: "amount_correction",
              status: "pending",
              reason: "Donor confirmed the larger amount.",
              requestedByProfileId: "profile_9",
              requestedByName: "Joel Ramirez",
              createdAt: "2026-05-26T00:00:00.000Z",
              proposedChange: [
                { label: "Amount", from: "$100.00", to: "$150.00" },
              ],
              viewerCanDecide: true,
            },
          ],
        },
      }),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: {
          groups: [
            {
              key: "high:correction_review",
              title: "Correction review",
              urgency: "high",
              count: 1,
              items: [
                {
                  id: "attention_9",
                  taskId: null,
                  issueType: "correction_review",
                  issueLabel: "Correction review",
                  urgency: "high",
                  status: "open",
                  summary,
                  contributionId: donationId,
                  donorId: "donor_1",
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
        },
      }),
    );

    const view = renderContributionsPage();

    const card = await view.findByTestId("correction-request-request_1");
    // The request carries its own change; the attention summary (which
    // production fills with the request's free-text reason) is not used.
    expect(card.textContent).toContain("$100.00");
    expect(card.textContent).toContain("$150.00");
    expect(card.textContent).toContain("Joel Ramirez");
    expect(card.textContent).not.toContain(summary);
  });

  it("renders a blocked refund reason inline in the Hub detail overlay", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012b";
    mockSearch = `gift=${donationId}`;
    const detailPayload = makeDetailPayload(donationId, "Blocked Refund Donor");
    const blockedDetail = {
      requestId: "req-page",
      contribution: {
        ...detailPayload.contribution,
        revision: "2026-05-26T00:00:00.000Z#0",
        actionAvailability: [
          {
            actionType: "refund",
            available: false,
            blockedReason:
              "This gift has no payment provider charge to refund against.",
            nextStep:
              "Offline gifts are corrected through adjustments rather than provider refunds.",
            riskLevel: "high",
          },
        ],
      },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => blockedDetail,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    const refundButton = await view.findByRole("button", {
      name: /refund gift/i,
    });
    expect(refundButton).toHaveProperty("disabled", true);
    expect(
      view.getByText(/no payment provider charge to refund against/i),
    ).toBeTruthy();
    expect(view.queryByTestId("contribution-operation-shell")).toBeNull();
  });

  it("renders deep-linked detail source and anonymous state from shared row fields", async () => {
    const donationId = "00000000-0000-4000-8000-000000000129";
    mockSearch = `gift=${donationId}`;
    const detailPayload = makeDetailPayload(donationId, "Source Donor");
    detailPayload.contribution.gift.source = "mail";
    detailPayload.contribution.shared.donorId = null;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => detailPayload,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    expect(await view.findByText("Anonymous donor")).toBeTruthy();
    expect(view.getByText("Mail")).toBeTruthy();
  });

  it("keeps historical designation failures visible while CRM posting stays unavailable", async () => {
    const donationId = "00000000-0000-4000-8000-000000000131";
    mockSearch = `gift=${donationId}`;
    const baseDetail = makeDetailPayload(donationId, "Scoped Retry Donor");
    const detailPayload = {
      requestId: "req-page",
      contribution: {
        ...baseDetail.contribution,
        stagedGift: {
          id: "staged-9",
          status: "posted",
          receiptStatus: "sent",
          crmPostStatus: "failed",
          reviewReason: null,
          twentyRecordId: null,
        },
        actionAvailability: [
          {
            actionType: "retry_staged_gift",
            available: false,
            blockedReason:
              "CRM posting actions are unavailable because external CRM posting is no longer an active product workflow.",
            nextStep:
              "Treat the recorded posting state as historical evidence. Current CRM data is maintained in Asym; any future provider recovery requires a new audited integration workflow.",
            riskLevel: "low",
          },
        ],
        crm: {
          postStatus: "failed",
          twentyRecordId: null,
          parent: {
            status: "posted",
            twentyRecordId: "twenty-parent-9",
            lastError: null,
          },
          designationRecords: [
            {
              allocationId: "alloc-2",
              status: "failed",
              twentyRecordId: null,
              lastError: "Twenty rejected the designation record.",
            },
          ],
          failedScopes: [{ scope: "designation", allocationId: "alloc-2" }],
          adapterLimitation: null,
        },
      },
    };
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/actions")) {
          return {
            ok: true,
            init,
            json: async () => ({
              result: {
                auditEventId: "audit-31",
                taskIds: [],
                canonicalContribution: {},
              },
              requestId: "req-action",
            }),
          };
        }
        return {
          ok: true,
          json: async () => detailPayload,
        };
      });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    expect(await view.findByText("Historical CRM posting")).toBeTruthy();
    expect(view.getByText(/rejected the designation record/i)).toBeTruthy();

    expect(view.queryByRole("button", { name: /retry this line/i })).toBeNull();
    expect(
      view.getAllByText(/no longer an active product workflow/i).length,
    ).toBeGreaterThan(0);
    expect(
      view.getAllByText(/historical evidence.*Asym/i).length,
    ).toBeGreaterThan(0);
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
    ).toBe(false);
  });

  it("strips invalid gift query params before fetching detail", async () => {
    mockSearch = "status=completed&gift=not-a-uuid";
    const fetchMock = vi.fn();
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    renderContributionsPage();

    await waitFor(() => {
      expect(routerReplaceMock).toHaveBeenCalledWith(
        "/contributions?status=completed",
        { scroll: false },
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
    // Say why the link was dropped instead of silently landing on the list.
    const { toast } = await import("sonner");
    expect(toast.error).toHaveBeenCalledWith(
      "That contribution link isn’t valid.",
      { id: "invalid-contribution-link" },
    );
  });

  it("opens seeded gift links whose ids fall outside the RFC version range", async () => {
    const donationId = "80000000-0000-0000-0000-000000000001";
    mockSearch = `gift=${donationId}`;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makeDetailPayload(donationId, "Seeded Donor"),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();

    expect(await view.findByText("Seeded Donor")).toBeTruthy();
    expect(routerReplaceMock).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(donationId);
    const { toast } = await import("sonner");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("smart close removes only the gift selection from route state", async () => {
    const donationId = "00000000-0000-4000-8000-000000000125";
    mockSearch = `status=completed&search=sarah&gift=${donationId}`;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makeDetailPayload(donationId, "Smart Close Donor"),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();
    expect(await view.findByText("Smart Close Donor")).toBeTruthy();
    // No processor reference: the internal donation id is never shown as a
    // transaction ID, and the copy action names what it really copies.
    expect(view.queryByText(donationId)).toBeNull();
    expect(
      view.queryByRole("button", { name: "Copy transaction ID" }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Copy gift ID" })).toBeTruthy();

    fireEvent.click(
      view.getByRole("button", { name: /close contribution details/i }),
    );

    expect(routerReplaceMock).toHaveBeenCalledWith(
      "/contributions?status=completed&search=sarah",
      { scroll: false },
    );
  });

  it("restores focus to the opener when the detail overlay closes", async () => {
    const donationId = "00000000-0000-4000-8000-000000000126";
    useMissionControlNeedsAttentionMock.mockReturnValue(
      mockQuery({
        data: {
          groups: [
            {
              key: "critical:receipt_failed",
              title: "Receipt",
              urgency: "high",
              count: 1,
              items: [
                {
                  id: "attention_focus",
                  taskId: "task_focus",
                  issueType: "receipt_failed",
                  issueLabel: "Receipt",
                  urgency: "high",
                  status: "open",
                  summary: "Receipt email failed",
                  contributionId: donationId,
                  donorId: "donor_1",
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
        },
        isError: false,
        isPending: false,
      }),
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makeDetailPayload(donationId, "Focus Donor"),
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();
    const opener = view.getByRole("button", { name: /open contribution/i });
    opener.focus();
    fireEvent.click(opener);

    expect(await view.findByText("Focus Donor")).toBeTruthy();

    fireEvent.click(
      view.getByRole("button", { name: /close contribution details/i }),
    );

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("shows the freshness indicator after an overlay operation succeeds and auto-hides it", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012c";
    mockSearch = `gift=${donationId}`;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/actions")) {
        return { ok: true, json: async () => actionAnswer() };
      }
      return {
        ok: true,
        json: async () =>
          makeReceiptActionablePayload(donationId, "Freshness Donor"),
      };
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();
    expect(await view.findByText("Freshness Donor")).toBeTruthy();
    expect(view.queryByText("Updated just now")).toBeNull();

    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    const indicator = await view.findByText("Updated just now");
    expect(indicator.textContent).toBe("Updated just now");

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

  it("sends the loaded detail revision with direct overlay staged-gift actions", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012d";
    mockSearch = `gift=${donationId}`;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/actions")) {
        return { ok: true, json: async () => actionAnswer() };
      }
      return {
        ok: true,
        json: async () =>
          makeReceiptActionablePayload(donationId, "Revision Donor"),
      };
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();
    expect(await view.findByText("Revision Donor")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
      ).toBe(true);
    });
    const actionCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/actions"),
    );
    const body = JSON.parse((actionCall![1] as RequestInit).body as string);
    // Stale-save protection (ADR-CD-022): direct Send receipt / Approve /
    // Retry must pin the revision the staffer reviewed so the server can
    // 409 when the gift changed since this load.
    expect(body.expectedRevision).toBe("2026-05-26T00:00:00.000Z#0");
    expect(body.actionType).toBe("resend_receipt");
  });

  it("keeps the detail sheet open after a receipt send succeeds", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012e";
    mockSearch = `gift=${donationId}`;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/actions")) {
        return { ok: true, json: async () => actionAnswer() };
      }
      return {
        ok: true,
        json: async () =>
          makeReceiptActionablePayload(donationId, "Stay Open Donor"),
      };
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderContributionsPage();
    expect(await view.findByText("Stay Open Donor")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    const { toast } = await import("sonner");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Receipt send recorded.");
    });
    // The refreshed gift stays beside the success message instead of the
    // sheet closing on the staffer.
    expect(
      view.getByRole("button", { name: /close contribution details/i }),
    ).toBeTruthy();
    expect(view.getByText("Stay Open Donor")).toBeTruthy();
    expect(routerReplaceMock).not.toHaveBeenCalled();
  });

  it("invalidates every shared contribution surface after contribution mutations", async () => {
    const queryClient = {
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
    };

    await invalidateContributionOperationQueries(queryClient as never);

    expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
      { queryKey: ADMIN_CONTRIBUTIONS_QUERY_KEY },
      { throwOnError: false },
    );
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
      { queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY },
      { throwOnError: false },
    );
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
      { queryKey: ["admin", "contribution-detail"] },
      { throwOnError: false },
    );
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
      { queryKey: ADMIN_CRM_RECORD_DETAIL_QUERY_KEY_VALUE },
      { throwOnError: false },
    );
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
      { queryKey: ADMIN_CRM_RECORDS_QUERY_KEY_VALUE },
      { throwOnError: false },
    );
  });

  it("propagates throwOnError so refresh failures can surface to callers", async () => {
    const queryClient = {
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
    };

    await invalidateContributionOperationQueries(queryClient as never, {
      throwOnError: true,
    });

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(5);
    for (const call of queryClient.invalidateQueries.mock.calls) {
      expect(call[1]).toEqual({ throwOnError: true });
    }
  });

  it("does not show load failed while the query is pending", () => {
    useAdminContributionsMock.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: true,
        data: undefined,
        error: null,
      }),
    );

    const view = renderContributionsPage();

    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();
    expect(
      view.container.querySelector(
        '[data-boneyard="admin-contributions-content"]',
      ),
    ).toBeTruthy();
  });

  it("loadMockAdminContributions returns shallow-cloned rows from mockContributions", () => {
    const data = loadMockAdminContributions();
    expect(data).toEqual(mockContributions);
    for (let i = 0; i < data.length; i++) {
      expect(data[i]).not.toBe(mockContributions[i]);
    }
  });

  describe("shared contribution filter chips (issue #274)", () => {
    it("renders the shared filter chips and defers the inert designation_issue chip", async () => {
      useAdminContributionsMock.mockReturnValue(
        mockQuery({
          data: [makeHubContribution({ id: "c1", donorName: "Donor One" })],
        }),
      );

      const view = renderContributionsPage();
      await waitFor(() => {
        expect(view.getByText("Donor One")).toBeTruthy();
      });

      for (const label of [
        "Receipt affected",
        "Pending correction",
        "Approval state",
        "Refund state",
        "Historical CRM posting",
        "Recurring link",
      ]) {
        expect(getFilterChipTrigger(label)).toBeTruthy();
      }
      // Deferred: grid rows carry no designation issues, so the chip could
      // never match and must not render.
      expect(view.queryByText("Designation issue")).toBeNull();
    });

    it("filters through the shared definitions and ANDs shared chips with the existing facets", async () => {
      const rows = [
        makeHubContribution({
          id: "cora",
          donorName: "Cora Correction",
          shared: {
            correctionState: "pending",
            receiptStatus: "sent",
            crmPostStatus: "failed",
          },
        }),
        // A second pending-correction row whose CRM post state is NOT failed:
        // it survives the first chip alongside Cora, then must be eliminated by
        // the second chip. Without it, Cora alone survives chip 1 and a
        // crm_post_state chip that matched everything would pass unnoticed.
        makeHubContribution({
          id: "cody",
          donorName: "Cody Correction",
          shared: {
            correctionState: "pending",
            crmPostStatus: "posted",
          },
        }),
        makeHubContribution({ id: "carl", donorName: "Carl Clean" }),
        makeHubContribution({
          id: "pete",
          donorName: "Pete Provider",
          type: "Recurring",
          shared: { recurringLinkState: "provider_only" },
        }),
      ];
      useAdminContributionsMock.mockReturnValue(mockQuery({ data: rows }));

      const view = renderContributionsPage();
      await waitFor(() => {
        expect(view.getByText("Cora Correction")).toBeTruthy();
        expect(view.getByText("Cody Correction")).toBeTruthy();
        expect(view.getByText("Carl Clean")).toBeTruthy();
        expect(view.getByText("Pete Provider")).toBeTruthy();
      });

      // Parity oracle: the Hub UI must keep exactly the rows the shared
      // evaluator keeps for the same filter stack. Two rows survive chip 1.
      expect(
        filterSharedContributions(rows, [{ id: "pending_correction" }]).map(
          (row) => row.donorName,
        ),
      ).toEqual(["Cora Correction", "Cody Correction"]);

      const pendingCorrectionPopup = await openFilterChip("Pending correction");
      await toggleChipOption(pendingCorrectionPopup, /^Pending correction/);

      await waitFor(() => {
        expect(view.getByText("Cora Correction")).toBeTruthy();
        expect(view.getByText("Cody Correction")).toBeTruthy();
        expect(view.queryByText("Carl Clean")).toBeNull();
        expect(view.queryByText("Pete Provider")).toBeNull();
      });

      // Stacking a second shared chip strictly reduces the set (Cody is
      // pending-correction but posted, not failed), proving both AND semantics
      // and that the crm_post_state chip actually discriminates.
      expect(
        filterSharedContributions(rows, [
          { id: "pending_correction" },
          { id: "crm_post_state", value: "failed" },
        ]).map((row) => row.donorName),
      ).toEqual(["Cora Correction"]);

      const crmPostStatePopup = await openFilterChip("Historical CRM posting");
      await toggleChipOption(crmPostStatePopup, /^Failed/);

      await waitFor(() => {
        expect(view.getByText("Cora Correction")).toBeTruthy();
        expect(view.queryByText("Cody Correction")).toBeNull();
        expect(view.queryByText("Carl Clean")).toBeNull();
        expect(view.queryByText("Pete Provider")).toBeNull();
      });

      // Existing chips still AND with the shared chips: Cora is One-time, so
      // adding Type=Recurring empties the result set.
      const typePopup = await openFilterChip("Type");
      await toggleChipOption(typePopup, /^Recurring/);

      await waitFor(() => {
        expect(view.queryByText("Cora Correction")).toBeNull();
        expect(view.getByText("No contributions found")).toBeTruthy();
      });
    });

    it("matches Refunded via row.shared.paymentStatus when the grid status stayed completed", async () => {
      const rows = [
        makeHubContribution({
          id: "rachel",
          donorName: "Rachel Refund",
          status: "completed",
          shared: {
            paymentStatus: "refunded",
            refundState: "refunded",
            refundedAmountCents: 10000,
          },
        }),
        makeHubContribution({ id: "carl", donorName: "Carl Clean" }),
        makeHubContribution({
          id: "pat",
          donorName: "Pat Processing",
          status: "processing",
          shared: { paymentStatus: "pending" },
        }),
        makeHubContribution({
          id: "penny",
          donorName: "Penny Pending",
          status: "pending",
          shared: { paymentStatus: "pending" },
        }),
      ];
      useAdminContributionsMock.mockReturnValue(mockQuery({ data: rows }));

      const view = renderContributionsPage();
      await waitFor(() => {
        expect(view.getByText("Rachel Refund")).toBeTruthy();
      });

      expect(
        filterSharedContributions(rows, [
          { id: "payment_status", value: "refunded" },
        ]).map((row) => row.donorName),
      ).toEqual(["Rachel Refund"]);

      const statusPopup = await openFilterChip("Status");
      await toggleChipOption(statusPopup, /^Refunded/);

      // The fully refunded gift whose donations.status stayed "completed"
      // must appear under Refunded (shared meaning), like it does in CRM.
      await waitFor(() => {
        expect(view.getByText("Rachel Refund")).toBeTruthy();
        expect(view.queryByText("Carl Clean")).toBeNull();
        expect(view.queryByText("Pat Processing")).toBeNull();
      });

      // Completed uses the shared meaning too: the refunded gift no longer
      // counts as completed even though its grid status still says so.
      await toggleChipOption(statusPopup, /^Refunded/);
      await toggleChipOption(statusPopup, /^Completed/);

      await waitFor(() => {
        expect(view.getByText("Carl Clean")).toBeTruthy();
        expect(view.queryByText("Rachel Refund")).toBeNull();
        expect(view.queryByText("Pat Processing")).toBeNull();
      });

      // Hub-only "processing" keeps working as an extension selection and
      // ORs with the shared vocabulary inside the Status chip.
      await toggleChipOption(statusPopup, /^Processing/);

      await waitFor(() => {
        expect(view.getByText("Carl Clean")).toBeTruthy();
        expect(view.getByText("Pat Processing")).toBeTruthy();
        expect(view.queryByText("Rachel Refund")).toBeNull();
      });

      // Processing is the Hub's own split of shared "pending": each gift sits
      // under one Status option, so Pending leaves processing gifts out.
      await toggleChipOption(statusPopup, /^Completed/);
      await toggleChipOption(statusPopup, /^Processing/);
      await toggleChipOption(statusPopup, /^Pending/);

      await waitFor(() => {
        expect(view.getByText("Penny Pending")).toBeTruthy();
        expect(view.queryByText("Pat Processing")).toBeNull();
        expect(view.queryByText("Carl Clean")).toBeNull();
        expect(view.queryByText("Rachel Refund")).toBeNull();
      });
    });
  });

  it("keeps boneyard fixture timestamps deterministic", () => {
    expect(boneyardContributionsFixture).toMatchObject([
      {
        date: "2026-04-16T12:00:00.000Z",
        contributionDate: "2026-04-16T12:00:00.000Z",
        createdAt: "2026-04-16T12:00:00.000Z",
        updatedAt: "2026-04-16T12:00:00.000Z",
      },
      {
        date: "2026-04-16T12:00:00.000Z",
        contributionDate: "2026-04-16T12:00:00.000Z",
        createdAt: "2026-04-16T12:00:00.000Z",
        updatedAt: "2026-04-16T12:00:00.000Z",
      },
    ]);
  });

  describe("AL-2681 WP8d PR 2: a fund's gifts (/contributions?fundId=)", () => {
    const FUND = "aaaaaaaa-0000-4000-8000-00000000000a";
    const GINA = "00000000-0000-4000-8000-0000000000f1";
    const PAUL = "00000000-0000-4000-8000-0000000000f2";
    const MINA = "00000000-0000-4000-8000-0000000000f3";
    const hubRows = () => [
      makeHubContribution({ id: GINA, donorName: "Gina General" }),
      makeHubContribution({ id: PAUL, donorName: "Paul Posted" }),
      makeHubContribution({ id: MINA, donorName: "Mina Missionary" }),
    ];
    const generalGifts = {
      fund: {
        id: FUND,
        name: "General Fund",
        restrictionClass: "unrestricted",
        isActive: true,
      },
      donationIds: [GINA, PAUL],
      giftCount: 2,
      netGivingCents: 8500,
      currencies: ["usd"],
      completeness: {
        complete: true,
        donationLimit: 50000,
        includedGiftCount: 6,
      },
    };

    beforeEach(() => {
      useAdminContributionsMock.mockReturnValue(mockQuery({ data: hubRows() }));
    });

    it("asks for nothing and shows every gift without a fund filter", async () => {
      const view = renderContributionsPage();
      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
      expect(useOrganizationFundGiftsMock).toHaveBeenLastCalledWith(null);
      expect(view.queryByRole("region", { name: "Fund filter" })).toBeNull();
      expect(
        view.queryByRole("button", { name: "Organization funds" }),
      ).toBeNull();
    });

    it("offers Organization funds with no fund filter to a holder of both capabilities, asks nothing until it is chosen, and the control sets funds=organization", async () => {
      const view = renderContributionsPage({
        canChooseOrganizationFunds: true,
      });
      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
      expect(useOrganizationFundGiftsMock).toHaveBeenLastCalledWith(null);

      const control = view.getByRole("button", { name: "Organization funds" });
      control.focus();
      expect(document.activeElement).toBe(control);
      fireEvent.click(control);

      expect(routerReplaceMock).toHaveBeenLastCalledWith(
        "/contributions?funds=organization",
        { scroll: false },
      );
      await waitFor(() => {
        expect(useOrganizationFundGiftsMock).toHaveBeenLastCalledWith({
          fundId: null,
        });
      });
    });

    it("shows only the fund's gifts, with its Reports figures, and clears back to every gift", async () => {
      mockSearch = `fundId=${FUND}`;
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({ gifts: generalGifts }),
      );

      const view = renderContributionsPage();
      await waitFor(() => {
        expect(view.getByText("Gina General")).toBeTruthy();
      });
      expect(view.getByText("Paul Posted")).toBeTruthy();
      expect(view.queryByText("Mina Missionary")).toBeNull();
      expect(useOrganizationFundGiftsMock).toHaveBeenLastCalledWith({
        fundId: FUND,
      });

      const filter = view.getByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toContain("General Fund");
      expect(filter.textContent).toMatch(/checks and bank transfers.*import/i);
      expect(filter.textContent).toContain("Unrestricted");
      expect(filter.textContent).toContain("$85.00");
      expect(filter.textContent).toContain("2 gifts");

      fireEvent.click(
        within(filter).getByRole("button", { name: "Clear fund filter" }),
      );
      expect(routerReplaceMock).toHaveBeenLastCalledWith("/contributions", {
        scroll: false,
      });
      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
      expect(view.queryByRole("region", { name: "Fund filter" })).toBeNull();
    });

    it("widens to every organization fund with the Organization funds chip", async () => {
      mockSearch = `fundId=${FUND}&status=completed`;
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({ gifts: generalGifts }),
      );

      const view = renderContributionsPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      fireEvent.click(
        within(filter).getByRole("button", { name: "All organization funds" }),
      );
      expect(routerReplaceMock).toHaveBeenLastCalledWith(
        "/contributions?status=completed&funds=organization",
        { scroll: false },
      );
      await waitFor(() => {
        expect(useOrganizationFundGiftsMock).toHaveBeenLastCalledWith({
          fundId: null,
        });
      });
    });

    it("never adds currencies together for the Organization funds chip", async () => {
      mockSearch = "funds=organization";
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({
          gifts: {
            ...generalGifts,
            fund: null,
            donationIds: [GINA, PAUL, MINA],
            giftCount: 3,
            netGivingCents: null,
            currencies: ["eur", "usd"],
          },
        }),
      );

      const view = renderContributionsPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toContain("Organization funds");
      expect(filter.textContent).toContain("can't be added together");
      expect(filter.textContent).not.toContain("$");
      expect(
        within(filter).queryByRole("button", {
          name: "All organization funds",
        }),
      ).toBeNull();
      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
    });

    it("says how many of the fund's gifts the list holds when it holds fewer", async () => {
      mockSearch = `fundId=${FUND}`;
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({
          gifts: {
            ...generalGifts,
            donationIds: [GINA, PAUL, "00000000-0000-4000-8000-0000000000f9"],
            giftCount: 3,
          },
        }),
      );

      const view = renderContributionsPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toContain("Showing 2 of 3 gifts");
    });

    it("shows no gift at all when the fund's gifts can't be read", async () => {
      mockSearch = `fundId=${FUND}`;
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({ isError: true, errorStatus: 500 }),
      );

      const view = renderContributionsPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toMatch(/Couldn.t load this fund.s gifts/);
      expect(view.queryByText("Gina General")).toBeNull();
      expect(view.queryByText("Mina Missionary")).toBeNull();
    });

    it("says a fund outside the organization's own funds isn't one", async () => {
      mockSearch = "fundId=aaaaaaaa-0000-4000-8000-000000000011";
      useOrganizationFundGiftsMock.mockReturnValue(
        fundGiftsState({ isError: true, errorStatus: 404 }),
      );

      const view = renderContributionsPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toMatch(
        /isn.t one of your organization.s funds/,
      );
      expect(view.queryByText("Mina Missionary")).toBeNull();
    });
  });
});
