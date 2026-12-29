// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}

import { contributionRequests } from "./contribution-requests";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useSyncExternalStore } from "react";
import { readFileSync } from "node:fs";
// jsdom's global URL rewrites file: bases; Node's own URL keeps a real
// file: URL for readFileSync on Windows.
import { URL as NodeURL, fileURLToPath } from "node:url";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { renderToStaticMarkup } from "react-dom/server";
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
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { toast } from "sonner";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import ContributionsLoading from "../../../../../apps/admin/app/(app)/contributions/loading";
import { filterSharedContributions } from "../../../../../packages/api/src/admin/contribution-shared";

import type { Contribution } from "../../../../../apps/admin/app/(app)/contributions/types";
import type { OrganizationFundGiftsResponse } from "@asym/database/types";
import { QueryClient } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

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

type WorkspaceProps = React.ComponentProps<typeof Workspace>;

const abortSignal: unknown = expect.any(AbortSignal);

const contributions = vi.fn<() => WorkspaceProps["contributionsQuery"]>();
const attention = vi.fn<() => WorkspaceProps["needsAttentionQuery"]>();

const ADMIN_CRM_RECORD_DETAIL_QUERY_KEY_VALUE = [
  "admin",
  "crm",
  "records",
  "detail",
] as const;

const ADMIN_CRM_RECORDS_QUERY_KEY_VALUE = ["admin", "crm", "records"] as const;

const routerPushMock = vi.fn();
const routerReplaceMock = vi.fn();
let mockSearch = "";
const routeListeners = new Set<() => void>();

const router = {
  bfcacheId: "initial",
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: routerReplaceMock,
  refresh: vi.fn(),
  push: routerPushMock,
};

function ContributionsRoute({ children }: { children: React.ReactNode }) {
  const search = useSyncExternalStore(
    (listener) => {
      routeListeners.add(listener);

      return () => {
        routeListeners.delete(listener);
      };
    },
    () => mockSearch,
  );

  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/contributions">
        <SearchParamsContext value={new URLSearchParams(search)}>
          {children}
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

let Workspace: typeof import("../../../../../apps/admin/app/(app)/contributions/page-client").ContributionsWorkspace;
let forgetHeldBulkReceipt: typeof import("../../../../../apps/admin/app/(app)/contributions/main-body").forgetHeldBulkReceipt;

let ContributionsPage: ContributionsPageComponent;
let ADMIN_CONTRIBUTIONS_QUERY_KEY: UseAdminContributionsModule["ADMIN_CONTRIBUTIONS_QUERY_KEY"];
let MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: DatabaseHooksModule["MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY"];
let boneyardContributionsFixture: ContributionsDataModule["boneyardContributionsFixture"];

const { serveGift, verifyRequests } = contributionRequests();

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
        amountCents: 10_000,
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
        value: 10_000,
        gross: 10_000,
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
      auditEvents: [],
      corrections: [],
      // Original donation truth — the refund shell derives its figures from
      // this basis, never the adjusted effective amount (#265).
      original: {
        amountCents: 10_000,
        fundId: "fund_1",
        missionaryId: null,
        paymentStatus: "completed",
      },
      tasks: [],
      batches: [],
      donorVisible: {
        status: "Succeeded",
        historyUpdatedImmediately: true,
        amount: 10_000,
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
      amountCents: 10_000,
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
    amount: 10_000,
    amountGross: 10_000,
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
    giverWithheld: false,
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

  const trigger = body.queryByRole("button", {
    name: (name) => name === label,
  });

  if (trigger) {
    return trigger;
  }

  // Shared CRM/Hub chips live behind the toolbar's "More filters" toggle.
  const moreFilters = body.getByRole("button", { name: /more filters/i });

  if (moreFilters.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(moreFilters);
  }

  return body.getByRole("button", { name: (name) => name === label });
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

  return await within(document.body).findByRole("dialog", {
    name: `Filter by ${label}`,
  });
}

async function toggleChipOption(popup: HTMLElement, optionName: RegExp) {
  const option = await within(popup).findByRole("button", {
    name: optionName,
  });

  fireEvent.click(option);
}

function mockQuery<T extends object>(partial: T) {
  return {
    isError: false,
    isPending: false,
    isLoadingOlder: false,
    loadIssue: null,
    data: undefined,
    error: null,
    refetch: vi.fn().mockResolvedValue({}),
    ...partial,
  };
}

function renderContributionsPage(
  props: {
    canChooseOrganizationFunds?: boolean;
    canUseProviderActions?: boolean;
  } = {},
) {
  return render(
    <ContributionsRoute>
      <QueryProvider>
        <Workspace
          {...props}
          contributionsQuery={contributions()}
          needsAttentionQuery={attention()}
        />
      </QueryProvider>
    </ContributionsRoute>,
  );
}

function installDom() {
  // Vitest owns the jsdom Window; its document getter cannot be replaced.
  document.body.replaceChildren();

  if (!Object.hasOwn(globalThis.Element.prototype, "scrollIntoView")) {
    globalThis.Element.prototype.scrollIntoView = function scrollIntoView() {};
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

  const mainBodyModule =
    await import("../../../../../apps/admin/app/(app)/contributions/main-body");

  ContributionsPage = pageClientModule.default;
  Workspace = pageClientModule.ContributionsWorkspace;
  forgetHeldBulkReceipt = mainBodyModule.forgetHeldBulkReceipt;
  invalidateContributionOperationQueries = (
    await import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-query")
  ).invalidateContributionOperationQueries;
  boneyardContributionsFixture = dataModule.boneyardContributionsFixture;
  ADMIN_CONTRIBUTIONS_QUERY_KEY =
    useAdminContributionsModule.ADMIN_CONTRIBUTIONS_QUERY_KEY;
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY =
    databaseHooksModule.MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY;
}

describe("apps/admin/app/(app)/contributions/page-client", () => {
  beforeEach(async () => {
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "error");
    delete process.env.NEXT_PUBLIC_ADMIN_CONTRIBUTIONS_USE_MOCK;
    mockSearch = "";

    const navigate = (url: string) => {
      mockSearch = url.split("?")[1] ?? "";

      for (const listener of routeListeners) {
        listener();
      }
    };

    routerPushMock.mockImplementation(navigate);
    routerReplaceMock.mockImplementation(navigate);
    serveGift(null, vi.fn());
    installDom();
    await loadEnvSensitiveModules();

    contributions.mockReset();
    contributions.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: [],
        error: null,
      }),
    );
    attention.mockReturnValue(
      mockQuery({
        data: { groups: [], items: [] },
        isError: false,
        isPending: false,
      }),
    );
  }, 90_000);

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();

    if (typeof window !== "undefined") {
      if (windowConfirmDescriptor) {
        Object.defineProperty(window, "confirm", windowConfirmDescriptor);
      } else {
        Reflect.deleteProperty(window, "confirm");
      }
    }

    verifyRequests();
  });

  it("exports a client component (function) that renders the contributions UI", () => {
    expect(ContributionsPage).toBeTypeOf("function");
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
    expect(view.getByRole("button", { name: "Monthly gifts" })).toBeTruthy();
  });

  it("opens the requested stops a follow-up links to, and clears the link when the list closes", async () => {
    mockSearch = "monthlyGifts=stopping&status=completed";

    const requests = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ commitments: [], canCancel: true, canAdopt: true }),
      );

    vi.stubGlobal("fetch", requests);

    const view = renderContributionsPage();

    await expect(
      view.findByText("No monthly gifts are waiting to be stopped."),
    ).resolves.toBeTruthy();
    expect(requests.mock.calls.map(([path]) => path)).toEqual([
      "/api/admin/recurring?status=stop_pending",
    ]);

    fireEvent.click(view.getByRole("button", { name: "Monthly gifts" }));
    expect(routerReplaceMock).toHaveBeenLastCalledWith(
      "/contributions?status=completed",
      { scroll: false },
    );
    expect(view.queryByText("Showing only requested stops.")).toBeNull();
  });

  it("omits offline gift entry and the inactive Export action (AL-2681)", async () => {
    const view = renderContributionsPage({ canChooseOrganizationFunds: true });

    await view.findByRole("heading", { name: "Contributions" });
    expect(
      view.queryByRole("button", { name: /Enter offline gift/i }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: "Export" })).toBeNull();
  });

  it("opens the parked payments a follow-up links to, and clears the link when the list closes", async () => {
    mockSearch = "parked=open&status=completed";

    const requests = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ items: [], next: null }));

    vi.stubGlobal("fetch", requests);
    const view = renderContributionsPage({ canUseProviderActions: true });

    await expect(view.findByText("No parked payments.")).resolves.toBeTruthy();
    const toggle = view.getByRole("button", { name: "Review parked payments" });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(routerReplaceMock).toHaveBeenLastCalledWith(
      "/contributions?status=completed",
      { scroll: false },
    );
    expect(view.queryByText("No parked payments.")).toBeNull();
  });

  it("tells a person without the right who can review parked payments", async () => {
    mockSearch = "parked=open";
    const view = renderContributionsPage();

    await expect(
      view.findByText(
        "Your role can't review parked payments. Ask an administrator of your organization.",
      ),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Review parked payments" }),
    ).toBeNull();
  });

  it.each([
    { canUseProviderActions: true, offered: ["Transaction ID"] },
    { canUseProviderActions: false, offered: [] },
  ])(
    "offers the Transaction ID column on the page when provider actions are $canUseProviderActions: $offered",
    async ({ canUseProviderActions, offered }) => {
      contributions.mockReturnValue(
        mockQuery({ data: boneyardContributionsFixture }),
      );

      const view = renderContributionsPage({ canUseProviderActions });
      fireEvent.click(await view.findByRole("button", { name: "Columns" }));
      await view.findByRole("menuitemcheckbox", { name: "Entry method" });
      expect(
        view
          .queryAllByRole("menuitemcheckbox", { name: "Transaction ID" })
          .map((item) => item.textContent),
      ).toEqual(offered);
    },
  );

  it("says Needs attention could not load instead of hiding the panel", async () => {
    const refetch = vi.fn().mockResolvedValue({});
    attention.mockReturnValue(
      mockQuery({ data: undefined, isError: true, refetch }),
    );

    const view = renderContributionsPage();

    const note = await view.findByText(
      "Couldn't check Needs attention; open issues may be missing.",
    );

    const alert = note.closest('[role="alert"]');
    assert.instanceOf(alert, HTMLElement);
    expect(alert).toBeTruthy();
    fireEvent.click(
      within(alert).getByRole("button", {
        name: "Retry Needs attention check",
      }),
    );
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("keeps a working Needs attention check with nothing open quiet", async () => {
    const view = renderContributionsPage();

    await view.findByText("No contributions yet");
    expect(view.queryByText(/couldn't check needs attention/i)).toBeNull();
  });

  it("shows only the gifts load error when both queries fail", async () => {
    contributions.mockReturnValue(
      mockQuery({
        isError: true,
        data: undefined,
        error: new Error("Network down"),
      }),
    );
    attention.mockReturnValue(mockQuery({ data: undefined, isError: true }));

    const view = renderContributionsPage();

    await view.findByText("Network down");
    expect(view.queryByText(/couldn't check needs attention/i)).toBeNull();
  });

  it.each([401, 403])(
    "offers no Retry when contributions return %i",
    (status) => {
      contributions.mockReturnValue(
        mockQuery({
          isError: true,
          error: Object.assign(new Error("Could not load contributions."), {
            status,
          }),
        }),
      );

      const alert = renderContributionsPage().getByRole("alert");
      expect(
        within(alert).queryByRole("button", { name: /retry/i }),
      ).toBeNull();
      expect(alert.textContent).toContain("Access required");
      expect(alert.textContent).not.toMatch(/retry/i);
    },
  );

  it("shows load failed and retries a server error", () => {
    const refetch = vi.fn().mockResolvedValue({});
    contributions.mockReturnValue(
      mockQuery({
        isError: true,
        isPending: false,
        data: undefined,
        error: Object.assign(new Error("Upstream unavailable"), {
          status: 503,
        }),
        refetch,
      }),
    );

    const view = renderContributionsPage();

    expect(
      view.getByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeTruthy();
    expect(view.getByText("Upstream unavailable")).toBeTruthy();
    expect(view.getByRole("button", { name: "Monthly gifts" })).toBeTruthy();
    fireEvent.click(
      view.getByRole("button", { name: "Retry loading contributions" }),
    );
    expect(refetch).toHaveBeenCalledOnce();
    expect(view.queryByText("Sarah Mitchell")).toBeNull();
  });

  it.each(["Failed to load contributions.", "Could not load contributions."])(
    "gives a next step instead of echoing the generic failure %j",
    (message) => {
      contributions.mockReturnValue(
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
    contributions.mockReturnValue(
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
    contributions.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: rows,
        error: null,
      }),
    );

    const view = renderContributionsPage();

    const row1 = rows[0];
    assert.isDefined(row1);
    expect(view.getByText(row1.donorName)).toBeTruthy();
    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();
  });

  it("shows the newest gifts while older pages load and says the totals are partial", () => {
    const rows = boneyardContributionsFixture;
    contributions.mockReturnValue(
      mockQuery({ data: rows, isLoadingOlder: true }),
    );

    const view = renderContributionsPage();

    const row2 = rows[0];
    assert.isDefined(row2);
    expect(view.getByText(row2.donorName)).toBeTruthy();
    expect(view.getByText(/loading all gifts/i)).toBeTruthy();
  });

  it("keeps the newest gifts and distinguishes retries for older gifts and Needs attention", () => {
    const rows = boneyardContributionsFixture;
    const onRetry = vi.fn();
    const retryAttention = vi.fn().mockResolvedValue({});
    attention.mockReturnValue(
      mockQuery({ data: undefined, isError: true, refetch: retryAttention }),
    );
    contributions.mockReturnValue(
      mockQuery({
        data: rows,
        loadIssue: { kind: "older", message: "Gateway timeout", onRetry },
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByTestId("mc-contributions-live")).toBeTruthy();
    const row3 = rows[0];
    assert.isDefined(row3);
    expect(view.getByText(row3.donorName)).toBeTruthy();
    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();

    const alert = view
      .getByText(/couldn.t load older gifts/i)
      .closest('[role="alert"]');

    assert.instanceOf(alert, HTMLElement);

    fireEvent.click(
      view.getByRole("button", { name: "Retry loading older gifts" }),
    );
    expect(onRetry).toHaveBeenCalledOnce();
    expect(retryAttention).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByRole("button", { name: "Retry Needs attention check" }),
    );
    expect(retryAttention).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders Needs Attention groups from Mission Control task state", () => {
    const rows = boneyardContributionsFixture;
    contributions.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: rows,
        error: null,
      }),
    );
    const row4 = rows[0];
    assert.isDefined(row4);
    const row5 = rows[0];
    assert.isDefined(row5);
    attention.mockReturnValue(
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
                  contributionId: row4.id,
                  donorId: row5.donorId,
                  firstSeenAt: "2026-05-26T00:00:00.000Z",
                  lastSeenAt: "2026-05-26T01:00:00.000Z",
                },
              ],
            },
          ],
          items: [],
          hasMore: true,
        },
        isError: false,
        isPending: false,
      }),
    );

    const view = renderContributionsPage();

    expect(view.getByText("Needs attention")).toBeTruthy();
    expect(view.getByText("1+ items")).toBeTruthy();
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
        "utf-8",
      );

      expect(source).not.toContain("crm_post_failed");
      expect(source).not.toContain("retired-attention");
    }
  });

  it("opens with the grid filtered to one needs-attention kind from an ?attention= link", () => {
    mockSearch = "attention=critical%3Adonor_notification_failed";
    const rows = boneyardContributionsFixture;
    contributions.mockReturnValue(
      mockQuery({ isError: false, isPending: false, data: rows, error: null }),
    );
    const row6 = rows[0];
    assert.isDefined(row6);
    const row7 = rows[0];
    assert.isDefined(row7);
    attention.mockReturnValue(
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
                  contributionId: row6.id,
                  donorId: row7.donorId,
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
    contributions.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: false,
        data: [],
        error: null,
      }),
    );
    attention.mockReturnValue(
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

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        requestId: "req-page",
        contribution: {
          ...fullContributionDetail("00000000-0000-4000-8000-000000000123"),
          id: "00000000-0000-4000-8000-000000000123",
          shared: {
            donationId: "00000000-0000-4000-8000-000000000123",
            amountCents: 10_000,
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
            value: 10_000,
            gross: 10_000,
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
          auditEvents: [],
          corrections: [],
          tasks: [],
          batches: [],
          donorVisible: {
            status: "Succeeded",
            historyUpdatedImmediately: true,
            amount: 10_000,
            currency: "USD",
          },
        },
      }),
    );

    serveGift("00000000-0000-4000-8000-000000000123", fetchMock);

    const view = renderContributionsPage();

    fireEvent.click(view.getByRole("button", { name: /open contribution/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-operations/00000000-0000-4000-8000-000000000123",
        {
          headers: new Headers({ accept: "application/json" }),
          signal: abortSignal,
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      expect(
        Object.fromEntries(new Headers(fetchMock.mock.calls[0]?.[1]?.headers)),
      ).toEqual({
        accept: "application/json",
      });
    });
    await expect(view.findByText("Remote Donor")).resolves.toBeTruthy();
    expect(routerPushMock).toHaveBeenCalledWith(
      "/contributions?gift=00000000-0000-4000-8000-000000000123",
      { scroll: false },
    );
  });

  it("opens the shared detail overlay from a ?gift= deep link without any row click", async () => {
    mockSearch = "gift=00000000-0000-4000-8000-000000000124";

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        requestId: "req-page",
        contribution: {
          ...fullContributionDetail("00000000-0000-4000-8000-000000000124"),
          id: "00000000-0000-4000-8000-000000000124",
          shared: {
            donationId: "00000000-0000-4000-8000-000000000124",
            amountCents: 10_000,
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
            value: 10_000,
            gross: 10_000,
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
          auditEvents: [],
          corrections: [],
          tasks: [],
          batches: [],
          donorVisible: {
            status: "Succeeded",
            historyUpdatedImmediately: true,
            amount: 10_000,
            currency: "USD",
          },
        },
      }),
    );

    serveGift("00000000-0000-4000-8000-000000000124", fetchMock);

    const view = renderContributionsPage();

    await expect(view.findByText("Deep Link Donor")).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/contribution-operations/00000000-0000-4000-8000-000000000124",
      {
        headers: new Headers({ accept: "application/json" }),
        signal: abortSignal,
        credentials: "same-origin",
        cache: "no-store",
      },
    );
    expect(
      Object.fromEntries(new Headers(fetchMock.mock.calls[0]?.[1]?.headers)),
    ).toEqual({
      accept: "application/json",
    });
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

    serveGift(donationId, fetchMock);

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
    await expect(
      within(shell).findByText("Remaining refundable"),
    ).resolves.toBeTruthy();
    // Current amount and remaining refundable both show the $100.00 gift.
    expect(within(shell).getAllByText("$100.00").length).toBeGreaterThanOrEqual(
      2,
    );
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

    serveGift(donationId, fetchMock);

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

    const { requestId, contribution } = makeDetailPayload(
      donationId,
      "Source Donor",
    );

    const detailPayload = {
      requestId,
      contribution: {
        ...contribution,
        gift: { ...contribution.gift, source: "mail" },
        shared: { ...contribution.shared, donorId: null },
        giver: { isAnonymous: true, withheld: true },
      },
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => detailPayload,
    });

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();

    await expect(view.findByText("Anonymous donor")).resolves.toBeTruthy();
    expect(view.getByText("Mail")).toBeTruthy();
  });

  it("names a deep-linked gift with no donor record by what its intake holds, and never as anonymous unless it is (FR-101)", async () => {
    const donationId = "00000000-0000-4000-8000-000000000130";
    mockSearch = `gift=${donationId}`;

    const { requestId, contribution } = makeDetailPayload(
      donationId,
      "Walk-in Giver",
    );

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        requestId,
        contribution: {
          ...contribution,
          shared: { ...contribution.shared, donorId: null },
          giver: { isAnonymous: false, withheld: false },
        },
      }),
    });

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();

    await expect(view.findAllByText("Walk-in Giver")).resolves.not.toHaveLength(
      0,
    );
    expect(view.queryByText("Anonymous donor")).toBeNull();
    expect(view.queryByText("Asked to be anonymous")).toBeNull();
  });

  it("names the giver of a deep-linked anonymous gift to a reader the server shows it to, and says the giver asked for anonymity (FR-101)", async () => {
    const donationId = "00000000-0000-4000-8000-000000000132";
    mockSearch = `gift=${donationId}`;

    const { requestId, contribution } = makeDetailPayload(
      donationId,
      "Shown Giver",
    );

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        requestId,
        contribution: {
          ...contribution,
          giver: { isAnonymous: true, withheld: false },
        },
      }),
    });

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();

    await expect(
      view.findByText("Asked to be anonymous"),
    ).resolves.toBeTruthy();
    expect(view.getAllByText("Shown Giver")).not.toHaveLength(0);
    expect(view.queryByText("Anonymous donor")).toBeNull();
  });

  it("opens a gift with a recorded CRM post failure without a CRM post section", async () => {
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
        actionAvailability: [],
      },
    };

    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/actions")) {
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

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();

    await expect(
      view.findByRole("region", { name: "Details" }),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("region", { name: "Historical CRM posting" }),
    ).toBeNull();
    expect(view.queryByText("CRM post status")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/actions")),
    ).toBe(false);
  });

  it("strips invalid gift query params before fetching detail", async () => {
    mockSearch = "status=completed&gift=not-a-uuid";
    const fetchMock = vi.fn();
    serveGift(null, fetchMock);

    renderContributionsPage();

    await waitFor(() => {
      expect(routerReplaceMock).toHaveBeenCalledWith(
        "/contributions?status=completed",
        {
          scroll: false,
        },
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
    // Say why the link was dropped instead of silently landing on the list.
    expect(toast.error).toHaveBeenCalledWith(
      "That contribution link isn’t valid.",
      {
        id: "invalid-contribution-link",
      },
    );
  });

  it("opens seeded gift links whose ids fall outside the RFC version range", async () => {
    const donationId = "80000000-0000-0000-0000-000000000001";
    mockSearch = `gift=${donationId}`;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makeDetailPayload(donationId, "Seeded Donor"),
    });

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();

    await expect(view.findByText("Seeded Donor")).resolves.toBeTruthy();
    expect(routerReplaceMock).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(donationId);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("smart close removes only the gift selection from route state", async () => {
    const donationId = "00000000-0000-4000-8000-000000000125";
    mockSearch = `status=completed&search=sarah&gift=${donationId}`;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makeDetailPayload(donationId, "Smart Close Donor"),
    });

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();
    await expect(view.findByText("Smart Close Donor")).resolves.toBeTruthy();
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
      {
        scroll: false,
      },
    );
  });

  it("restores focus to the opener when the detail overlay closes", async () => {
    const donationId = "00000000-0000-4000-8000-000000000126";
    attention.mockReturnValue(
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

    serveGift(donationId, fetchMock);

    const view = renderContributionsPage();
    const opener = view.getByRole("button", { name: /open contribution/i });
    opener.focus();
    fireEvent.click(opener);

    await expect(view.findByText("Focus Donor")).resolves.toBeTruthy();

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
      if (url.includes("/actions")) {
        return { ok: true, json: async () => actionAnswer() };
      }

      return {
        ok: true,
        json: async () =>
          makeReceiptActionablePayload(donationId, "Freshness Donor"),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = renderContributionsPage();
    await expect(view.findByText("Freshness Donor")).resolves.toBeTruthy();
    expect(view.queryByText("Updated just now")).toBeNull();

    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    const indicator = await view.findByText("Updated just now");
    expect(indicator.textContent).toBe("Updated just now");

    const freshnessTimerCall = setTimeoutSpy.mock.calls.find(
      ([, delay]) => delay === 8000,
    );

    assert.isDefined(freshnessTimerCall);
    const [refresh] = freshnessTimerCall;
    assert.isFunction(refresh);
    act(() => {
      refresh();
    });
    expect(view.queryByText("Updated just now")).toBeNull();
    setTimeoutSpy.mockRestore();
  });

  it("sends the loaded detail revision with direct overlay staged-gift actions", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012d";
    mockSearch = `gift=${donationId}`;

    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      Response.json(
        url.includes("/actions")
          ? actionAnswer()
          : makeReceiptActionablePayload(donationId, "Revision Donor"),
      ),
    );

    serveGift(donationId, fetchMock, true);

    const view = renderContributionsPage();
    await expect(view.findByText("Revision Donor")).resolves.toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => url.includes("/actions")),
      ).toBe(true);
    });

    const actionCall = fetchMock.mock.calls.find(([url]) =>
      url.includes("/actions"),
    );

    const body = actionCall?.[1]?.body;

    // Stale-save protection (ADR-CD-022): direct Send receipt / Approve /
    // Retry must pin the revision the staffer reviewed so the server can
    // 409 when the gift changed since this load.
    expect(JSON.parse(z.string().parse(body))).toMatchObject({
      expectedRevision: "2026-05-26T00:00:00.000Z#0",
      actionType: "resend_receipt",
    });
  });

  it("keeps the detail sheet open after a receipt send succeeds (D-18, AL-2681: the success now says the receipt is queued)", async () => {
    const donationId = "00000000-0000-4000-8000-00000000012e";
    mockSearch = `gift=${donationId}`;

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/actions")) {
        return { ok: true, json: async () => actionAnswer() };
      }

      return {
        ok: true,
        json: async () =>
          makeReceiptActionablePayload(donationId, "Stay Open Donor"),
      };
    });

    serveGift(donationId, fetchMock, true);

    const view = renderContributionsPage();
    await expect(view.findByText("Stay Open Donor")).resolves.toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /send receipt/i }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/^Receipt queued\./),
      );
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
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateContributionOperationQueries(queryClient);

    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ADMIN_CONTRIBUTIONS_QUERY_KEY },
      { throwOnError: false },
    );
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY },
      { throwOnError: false },
    );
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ["admin", "contribution-detail"] },
      { throwOnError: false },
    );
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ADMIN_CRM_RECORD_DETAIL_QUERY_KEY_VALUE },
      { throwOnError: false },
    );
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ADMIN_CRM_RECORDS_QUERY_KEY_VALUE },
      { throwOnError: false },
    );
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ["admin", "gift-deductibility"] },
      { throwOnError: false },
    );
  });

  it("propagates throwOnError so refresh failures can surface to callers", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateContributionOperationQueries(queryClient, {
      throwOnError: true,
    });

    expect(invalidate).toHaveBeenCalledTimes(6);

    for (const call of invalidate.mock.calls) {
      expect(call[1]).toEqual({ throwOnError: true });
    }
  });

  it.each([
    { capabilities: [], mock: true, heights: [] },
    { capabilities: [], heights: ["h-9"] },
    {
      capabilities: ["admin.reports.view", "admin.gifts.manage"],
      heights: ["h-9", "h-8"],
    },
    {
      capabilities: [
        "contributions.use_provider_actions",
        "admin.reports.view",
        "admin.gifts.manage",
      ],
      heights: ["h-8", "h-9", "h-8"],
    },
  ])(
    "reserves the available control heights $heights above the loading grid",
    ({ capabilities, heights, mock }) => {
      if (mock) {
        vi.stubEnv("NEXT_PUBLIC_ADMIN_CONTRIBUTIONS_USE_MOCK", "1");
      }

      const initialState = createMCBootstrapState({
        capabilities,
        tenantId: "tenant",
        userId: "staff",
      });

      const html = renderToStaticMarkup(
        <MCProvider initialState={initialState}>
          <ContributionsLoading />
        </MCProvider>,
      );

      const frame = new DOMParser().parseFromString(html, "text/html");
      const grid = frame.querySelector('[aria-busy="true"]');
      assert.isNotNull(grid);

      const controls = [
        ...frame.querySelectorAll('[data-slot="skeleton"]'),
      ].filter((control) => !grid.contains(control));

      expect(grid.textContent).toContain("Loading contributions");
      expect(frame.querySelector("button")).toBeNull();
      expect(controls).toHaveLength(heights.length);

      for (const [index, control] of controls.entries()) {
        expect(
          control.compareDocumentPosition(grid) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(control.getAttribute("aria-hidden")).toBe("true");
        expect(control.classList).toContain(heights[index]);
        expect(control.classList).toContain("pointer-coarse:h-11");
      }
    },
  );

  it("keeps the controls available without duplicating them while the query is pending", () => {
    contributions.mockReturnValue(
      mockQuery({
        isError: false,
        isPending: true,
        data: undefined,
        error: null,
      }),
    );

    const view = renderContributionsPage({ canUseProviderActions: true });

    expect(
      view.queryByRole("heading", { name: "Couldn't load contributions" }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Monthly gifts" })).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Review parked payments" }),
    ).toBeTruthy();

    const grid = view.container.querySelector(
      '[data-boneyard="admin-contributions-content"]',
    );

    expect(grid).toBeTruthy();
    expect(
      grid?.querySelector('[data-slot="skeleton"][aria-hidden="true"]'),
    ).toBeNull();
  });

  describe("shared contribution filter chips (issue #274)", () => {
    it("renders the shared filter chips and defers the inert designation_issue chip", async () => {
      contributions.mockReturnValue(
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

      contributions.mockReturnValue(mockQuery({ data: rows }));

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
            refundedAmountCents: 10_000,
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

      contributions.mockReturnValue(mockQuery({ data: rows }));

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

    const hubRows = (): Contribution[] => [
      {
        ...makeHubContribution({ id: GINA, donorName: "Gina General" }),
        isLineBasedGift: true,
        stagedGiftId: "00000000-0000-4000-8000-000000000101",
        stagedGiftStatus: "posted",
      },
      {
        ...makeHubContribution({ id: PAUL, donorName: "Paul Posted" }),
        isLineBasedGift: true,
        stagedGiftId: "00000000-0000-4000-8000-000000000102",
        stagedGiftStatus: "posted",
      },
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
        donationLimit: 50_000,
        includedGiftCount: 6,
      },
    } satisfies OrganizationFundGiftsResponse;

    const giftsPath = "/api/admin/organization-funds/gifts";
    const fundPath = `${giftsPath}?fundId=${FUND}`;
    const fundReads: string[] = [];
    const failures: unknown[] = [];
    let batchResponder: (() => Response) | null = null;

    const answers = new Map<
      string,
      | OrganizationFundGiftsResponse
      | { status: 400 | 401 | 403 | 404 | 500 }
      | Promise<Response>
    >();

    const client = getQueryClient();
    const defaults = client.getDefaultOptions();
    const giftQueries = { queryKey: ["admin", "organization-funds", "gifts"] };

    function renderFundPage(
      props: React.ComponentProps<ContributionsPageComponent> = {},
    ) {
      return render(
        <ContributionsRoute>
          <QueryProvider>
            <ContributionsPage {...props} />
          </QueryProvider>
        </ContributionsRoute>,
      );
    }

    function observedFunds() {
      return client
        .getQueryCache()
        .findAll(giftQueries)
        .filter((query) => query.getObserversCount() > 0)
        .map((query) => ({
          key: query.queryKey.at(-1),
          active: query.isActive(),
        }));
    }

    beforeEach(() => {
      client.clear();
      client.setDefaultOptions({
        ...defaults,
        queries: { ...defaults.queries, retryDelay: 0 },
      });
      client.setQueryData(ADMIN_CONTRIBUTIONS_QUERY_KEY, {
        pageParams: [null],
        pages: [{ rows: hubRows(), hasMore: false, nextCursor: null }],
      });
      client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
        groups: [],
        items: [],
      });
      vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
        try {
          const method = init?.method ?? "GET";

          if (
            method === "POST" &&
            path === "/api/admin/contribution-batches" &&
            batchResponder !== null
          ) {
            return batchResponder();
          }

          const answer = answers.get(path);

          if (method !== "GET" || answer === undefined) {
            throw new Error(`Unexpected fund request: ${method} ${path}`);
          }

          fundReads.push(path);

          if (answer instanceof Promise) {
            return await answer;
          }

          return "status" in answer
            ? Response.json(
                { error: "Cannot read gifts" },
                { status: answer.status },
              )
            : Response.json(answer);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      });
    });

    afterEach(() => {
      cleanup();
      forgetHeldBulkReceipt();
      batchResponder = null;
      client.clear();
      client.setDefaultOptions(defaults);
      answers.clear();
      fundReads.length = 0;
      const errors = failures.splice(0);
      assert.deepEqual(errors, [], errors.join(" "));
    });

    it("asks for nothing and shows every gift without a fund filter", async () => {
      const view = renderFundPage();
      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
      expect(fundReads).toEqual([]);
      expect(observedFunds()).toEqual([{ key: "all", active: false }]);
      expect(view.queryByRole("region", { name: "Fund filter" })).toBeNull();
      expect(
        view.queryByRole("button", { name: "Organization funds" }),
      ).toBeNull();
    });

    it("offers Organization funds with no fund filter to a holder of both capabilities, asks nothing until it is chosen, and the control sets funds=organization", async () => {
      const view = renderFundPage({
        canChooseOrganizationFunds: true,
      });

      await waitFor(() => {
        expect(view.getByText("Mina Missionary")).toBeTruthy();
      });
      expect(fundReads).toEqual([]);
      expect(observedFunds()).toEqual([{ key: "all", active: false }]);

      answers.set(giftsPath, { ...generalGifts, fund: null });
      const control = view.getByRole("button", { name: "Organization funds" });
      control.focus();
      expect(document.activeElement).toBe(control);
      fireEvent.click(control);

      expect(routerReplaceMock).toHaveBeenLastCalledWith(
        "/contributions?funds=organization",
        {
          scroll: false,
        },
      );
      await waitFor(() => {
        expect(fundReads.at(-1)).toBe(giftsPath);
        expect(observedFunds()).toEqual([{ key: "all", active: true }]);
      });
    });

    it("shows only the fund's gifts, with its Reports figures, and clears back to every gift", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);

      const view = renderFundPage();
      await waitFor(() => {
        expect(view.getByText("Gina General")).toBeTruthy();
      });
      expect(view.getByText("Paul Posted")).toBeTruthy();
      expect(view.queryByText("Mina Missionary")).toBeNull();
      expect(fundReads).toEqual([fundPath]);
      expect(observedFunds()).toEqual([{ key: FUND, active: true }]);

      const filter = view.getByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toContain("General Fund");
      expect(
        within(filter).getByText(
          /^Checks and bank transfers [^.]*after the latest import aren’t shown yet\.$/u,
        ),
      ).toBeTruthy();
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
      expect(observedFunds()).toEqual([{ key: "all", active: false }]);
      expect(fundReads).toEqual([fundPath]);
    });

    it.each([
      {
        search: `fundId=${FUND}`,
        path: fundPath,
        title: "Fund: General Fund",
        status: 404,
      },
      {
        search: "funds=organization",
        path: giftsPath,
        title: "Organization funds",
        status: 403,
      },
    ] as const)(
      "keeps only the selected gifts and figures on a $search refresh failure and withdraws them on $status",
      async ({ search, path, title, status }) => {
        mockSearch = search;

        const gifts =
          path === fundPath ? generalGifts : { ...generalGifts, fund: null };

        answers.set(path, gifts);
        const view = renderFundPage();

        const filter = within(
          view.getByRole("region", { name: "Fund filter" }),
        );

        await view.findByText("Gina General");
        answers.set(path, { status: 500 });
        await act(() => client.invalidateQueries(giftQueries));

        await filter.findByText(/may be out of date/i);
        expect(filter.getByText(title)).toBeTruthy();
        expect(filter.getByText(/\$85\.00/)).toBeTruthy();
        expect(view.getByText("Gina General")).toBeTruthy();
        expect(view.queryByText("Mina Missionary")).toBeNull();

        answers.set(path, {
          ...gifts,
          donationIds: [PAUL],
          giftCount: 1,
          netGivingCents: 2000,
        });
        fireEvent.click(filter.getByRole("button", { name: "Retry" }));
        await filter.findByText(/\$20\.00/);
        expect(view.queryByText("Gina General")).toBeNull();
        expect(view.getByText("Paul Posted")).toBeTruthy();
        expect(filter.queryByText(/may be out of date/i)).toBeNull();

        answers.set(path, { status });
        await act(() => client.invalidateQueries(giftQueries));
        await filter.findByText(/no gifts are shown|none are shown/i);
        expect(filter.queryByText(/General Fund|\$20\.00/)).toBeNull();
        expect(view.queryByText("Paul Posted")).toBeNull();

        answers.set(path, { status: 500 });
        await act(() => client.invalidateQueries(giftQueries));
        await filter.findByRole("button", { name: "Try again" });
        expect(filter.queryByText(/General Fund|\$20\.00/)).toBeNull();
        expect(view.queryByText("Paul Posted")).toBeNull();
      },
    );

    async function showRetainedGifts() {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await view.findByText("Gina General");
      answers.set(fundPath, { status: 500 });
      await act(() => client.invalidateQueries(giftQueries));
      const retry = await view.findByRole("button", { name: "Retry" });
      expect(view.getByText("Gina General")).toBeTruthy();

      return { view, retry };
    }

    it("withdraws retained gifts on 403 headers even if Retry is pressed again while the body is pending", async () => {
      const { view, retry } = await showRetainedGifts();
      const body = Promise.withResolvers<undefined>();

      const stream = new ReadableStream({
        async start(controller) {
          await body.promise;
          controller.close();
        },
      });

      answers.set(
        fundPath,
        Promise.resolve(new Response(stream, { status: 403 })),
      );
      await act(async () => {
        fireEvent.click(retry);
      });
      answers.set(fundPath, { status: 500 });
      fireEvent.click(retry);

      try {
        await view.findByText(/none are shown/i);
        expect(view.queryByText("Gina General")).toBeNull();
        expect(view.queryByText(/\$85\.00/)).toBeNull();
      } finally {
        body.resolve(undefined);
      }
    });

    it("waits for the first Retry when pressed twice before a refusal arrives", async () => {
      const { view, retry } = await showRetainedGifts();
      const read = Promise.withResolvers<Response>();
      const previousReads = fundReads.length;
      answers.set(fundPath, read.promise);
      fireEvent.click(retry);
      answers.set(fundPath, { status: 500 });
      fireEvent.click(retry);
      read.resolve(new Response(null, { status: 403 }));

      await view.findByText(/none are shown/i);
      expect(view.queryByText("Gina General")).toBeNull();
      expect(fundReads).toHaveLength(previousReads + 1);
    });

    it.each([401, 403] as const)(
      "requires a new read of all organization gifts after a single fund returns %i",
      async (status) => {
        mockSearch = "funds=organization";
        answers.set(giftsPath, {
          ...generalGifts,
          fund: null,
          netGivingCents: 10_000,
        });
        const view = renderFundPage();
        await view.findByText("Gina General");

        const filter = within(
          view.getByRole("region", { name: "Fund filter" }),
        );

        expect(filter.getByText(/\$100\.00/)).toBeTruthy();

        answers.set(fundPath, { status });
        act(() => {
          routerReplaceMock(`/contributions?fundId=${FUND}`);
        });
        await filter.findByText(/none are shown/i);

        const read = Promise.withResolvers<Response>();
        answers.set(giftsPath, read.promise);
        fireEvent.click(
          filter.getByRole("button", { name: "All organization funds" }),
        );
        expect(view.queryByText("Gina General")).toBeNull();
        expect(filter.queryByText(/\$100\.00/)).toBeNull();
        expect(fundReads).toEqual([giftsPath, fundPath, giftsPath]);
        read.resolve(new Response(null, { status: 500 }));
        await filter.findByRole("button", { name: "Try again" });
        expect(view.queryByText("Gina General")).toBeNull();
      },
    );

    it("ignores a late fund refresh after all organization gifts are refused, then accepts a fresh read", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await view.findByText("Gina General");
      const all = Promise.withResolvers<Response>();
      answers.set(giftsPath, all.promise);
      fireEvent.click(
        view.getByRole("button", { name: "All organization funds" }),
      );

      const late = Promise.withResolvers<Response>();
      answers.set(fundPath, late.promise);

      const refresh = client.refetchQueries({
        ...giftQueries,
        type: "inactive",
      });

      expect(fundReads).toEqual([fundPath, giftsPath, fundPath]);
      all.resolve(new Response(null, { status: 403 }));
      await view.findByText(/none are shown/i);
      late.resolve(Response.json(generalGifts));
      await refresh;

      answers.set(fundPath, {
        ...generalGifts,
        donationIds: [PAUL],
        giftCount: 1,
        netGivingCents: 2000,
      });
      act(() => {
        routerReplaceMock(`/contributions?fundId=${FUND}`);
      });
      expect(view.queryByText("Gina General")).toBeNull();
      await view.findByText(/\$20\.00 net giving/);
      expect(view.getByText("Paul Posted")).toBeTruthy();
    });

    it("withdraws every spelling of a missing fund but keeps other authorized gift selections", async () => {
      const upperPath = `${giftsPath}?fundId=${FUND.toUpperCase()}`;
      mockSearch = "funds=organization";
      answers.set(giftsPath, { ...generalGifts, fund: null });
      const view = renderFundPage();
      await view.findByText("Gina General");
      answers.set(fundPath, generalGifts);
      answers.set(upperPath, generalGifts);
      act(() => {
        routerReplaceMock(`/contributions?fundId=${FUND}`);
      });
      await view.findByText("Fund: General Fund");
      act(() => {
        routerReplaceMock(`/contributions?fundId=${FUND.toUpperCase()}`);
      });
      await view.findByText("Fund: General Fund");

      answers.set(fundPath, { status: 404 });
      answers.set(upperPath, { status: 404 });
      await act(() =>
        client.invalidateQueries({ ...giftQueries, type: "active" }),
      );
      await view.findByText(/isn’t one of your organization’s funds/);
      act(() => {
        routerReplaceMock(`/contributions?fundId=${FUND}`);
      });
      expect(view.queryByText("Gina General")).toBeNull();
      expect(view.queryByText("Fund: General Fund")).toBeNull();
      fireEvent.click(
        view.getByRole("button", { name: "All organization funds" }),
      );
      expect(view.getByText("Gina General")).toBeTruthy();
      expect(fundReads.filter((path) => path === giftsPath)).toHaveLength(1);
    });

    it("blocks starting a new fund-scoped receipt batch while the fund filter refresh failed, and blocks confirming an already-open dialog until recovery", async () => {
      const { view, retry } = await showRetainedGifts();

      fireEvent.click(view.getByRole("checkbox", { name: /Gina General/ }));

      const sendReceipts = view.getByRole("button", { name: "Send receipts…" });
      expect(sendReceipts.getAttribute("aria-disabled")).toBe("true");
      expect(
        document.querySelector(
          `[id="${sendReceipts.getAttribute("aria-describedby")}"]`,
        )?.textContent,
      ).toBe("Refresh the fund filter before sending receipts.");
      fireEvent.click(sendReceipts);
      expect(view.queryByRole("alertdialog")).toBeNull();

      const pendingRetry = Promise.withResolvers<Response>();
      answers.set(fundPath, pendingRetry.promise);
      fireEvent.click(retry);
      expect(sendReceipts.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(sendReceipts);
      expect(view.queryByRole("alertdialog")).toBeNull();

      pendingRetry.resolve(Response.json(generalGifts));
      await waitFor(() =>
        expect(sendReceipts.getAttribute("aria-disabled")).toBeNull(),
      );

      sendReceipts.focus();
      fireEvent.click(sendReceipts);

      const dialog = await view.findByRole("alertdialog");

      const confirm = within(dialog).getByRole("button", {
        name: "Send receipts",
      });

      expect(confirm.getAttribute("aria-disabled")).toBeNull();
      confirm.focus();
      expect(document.activeElement).toBe(confirm);

      answers.set(fundPath, { status: 500 });
      await act(() => client.invalidateQueries(giftQueries));

      const dialogRetry = await within(dialog).findByRole("button", {
        name: "Retry",
      });

      expect(confirm.getAttribute("aria-disabled")).toBe("true");
      expect(
        document.querySelector(
          `[id="${confirm.getAttribute("aria-describedby")}"]`,
        )?.textContent,
      ).toBe("Refresh the fund filter before sending receipts.");
      expect(document.activeElement).toBe(confirm);

      const send = vi.spyOn(globalThis, "fetch");
      fireEvent.click(confirm);
      expect(send).not.toHaveBeenCalled();
      send.mockRestore();

      dialogRetry.focus();
      expect(document.activeElement).toBe(dialogRetry);
      answers.set(fundPath, generalGifts);
      fireEvent.click(dialogRetry);

      await waitFor(() =>
        expect(
          within(dialog).queryByRole("button", { name: "Retry" }),
        ).toBeNull(),
      );
      expect(confirm.getAttribute("aria-disabled")).toBeNull();
      expect(document.activeElement).toBe(confirm);
    });

    it.each(["one gift", "the whole page"] as const)(
      "retires the unsent confirmation for %s when a fund refresh removes a selected gift and restores focus safely",
      async (selection) => {
        mockSearch = `fundId=${FUND}`;
        answers.set(fundPath, generalGifts);
        const view = renderFundPage();
        await view.findByText("Gina General");

        const checkbox = view.getByRole("checkbox", {
          name: selection === "one gift" ? /Gina General/ : "Select all",
        });

        fireEvent.click(checkbox);

        const opener = view.getByRole("button", { name: "Send receipts…" });
        opener.focus();
        fireEvent.click(opener);

        const confirm = await view.findByRole("button", {
          name: "Send receipts",
        });

        confirm.focus();
        expect(confirm).toHaveProperty("disabled", false);

        const read = Promise.withResolvers<Response>();
        answers.set(fundPath, read.promise);
        const refresh = client.invalidateQueries(giftQueries);
        read.resolve(
          Response.json({
            ...generalGifts,
            donationIds: [PAUL],
            giftCount: 1,
            netGivingCents: 2000,
          }),
        );
        await act(() => refresh);
        await view.findByText(/\$20\.00 net giving/);
        expect(view.queryByText("Gina General")).toBeNull();

        const send = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
          Response.json(
            { error: "Batch refused" },
            {
              status: 400,
              headers: { [ROUTE_REFUSAL_HEADER]: "1" },
            },
          ),
        );

        fireEvent.click(confirm);
        expect(send).not.toHaveBeenCalled();
        await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
        expect(
          view
            .getByRole("checkbox", { name: /Paul Posted/ })
            .getAttribute("aria-checked"),
        ).toBe(selection === "one gift" ? "false" : "true");

        const gridFrame = document.querySelector("#contribution-gifts");
        assert.instanceOf(gridFrame, HTMLElement);
        expect(document.activeElement).not.toBe(document.body);
        expect(
          selection === "one gift"
            ? gridFrame.contains(document.activeElement)
            : document.activeElement === opener,
        ).toBe(true);
      },
    );

    it("preserves focus moved outside the confirmation dialog when automatic dismissal removes the sole selected gift", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await view.findByText("Gina General");

      const clearFilter = view.getByRole("button", {
        name: "Clear fund filter",
      });

      fireEvent.click(view.getByRole("checkbox", { name: /Gina General/ }));

      const opener = view.getByRole("button", { name: "Send receipts…" });
      opener.focus();
      fireEvent.click(opener);
      await view.findByRole("alertdialog");

      clearFilter.focus();
      expect(document.activeElement).toBe(clearFilter);

      answers.set(fundPath, {
        ...generalGifts,
        donationIds: [PAUL],
        giftCount: 1,
        netGivingCents: 2000,
      });
      await act(() => client.invalidateQueries(giftQueries));

      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      expect(view.queryByText("Gina General")).toBeNull();
      expect(document.activeElement).toBe(clearFilter);
    });

    it("lets staff keep or reopen a held receipt batch during a failed fund filter refresh", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await view.findByText("Gina General");

      const filter = view.getByRole("region", { name: "Fund filter" });

      fireEvent.click(view.getByRole("checkbox", { name: /Gina General/ }));
      fireEvent.click(view.getByRole("button", { name: "Send receipts…" }));

      const dialog = await view.findByRole("alertdialog");

      batchResponder = () =>
        Response.json({
          batch: {
            id: "batch-held-1",
            status: "running",
            summary: {
              processed: 0,
              succeeded: 0,
              skipped: 0,
              failed: 0,
              followUpTasksCreated: 0,
            },
          },
        });

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Send receipts" }),
      );
      await within(dialog).findByText(/The receipt batch may have been made/i);

      answers.set(fundPath, { status: 500 });
      await act(() => client.invalidateQueries(giftQueries));
      await within(filter).findByText(/may be out of date/i);

      expect(within(dialog).queryByText(/may be out of date/i)).toBeNull();
      expect(
        within(dialog)
          .getByRole("button", { name: "Send receipts" })
          .getAttribute("aria-disabled"),
      ).toBeNull();

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

      const reopenButton = view.getByRole("button", { name: "Send receipts…" });
      expect(reopenButton.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(reopenButton);

      const reopened = await view.findByRole("alertdialog");
      expect(within(reopened).queryByText(/may be out of date/i)).toBeNull();

      const retrySend = within(reopened).getByRole("button", {
        name: "Send receipts",
      });

      expect(retrySend.getAttribute("aria-disabled")).toBeNull();

      answers.set(
        "/api/admin/contributions?limit=100",
        Promise.resolve(
          Response.json({
            rows: hubRows(),
            hasMore: false,
            nextCursor: null,
          }),
        ),
      );
      answers.set(
        "/api/admin/mission-control/needs-attention",
        Promise.resolve(Response.json({ groups: [], items: [] })),
      );
      batchResponder = () =>
        Response.json({
          batch: {
            id: "batch-held-1",
            status: "complete",
            summary: {
              processed: 1,
              succeeded: 1,
              skipped: 0,
              failed: 0,
              followUpTasksCreated: 0,
            },
          },
        });

      fireEvent.click(retrySend);
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    });

    it("moves focus to the fund filter when Retry inside the receipt confirmation dialog is refused with 403", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await view.findByText("Gina General");

      fireEvent.click(view.getByRole("checkbox", { name: /Gina General/ }));

      const opener = view.getByRole("button", { name: "Send receipts…" });
      opener.focus();
      fireEvent.click(opener);

      const dialog = await view.findByRole("alertdialog");
      answers.set(fundPath, { status: 500 });
      await act(() => client.invalidateQueries(giftQueries));

      const dialogRetry = await within(dialog).findByRole("button", {
        name: "Retry",
      });

      dialogRetry.focus();
      expect(document.activeElement).toBe(dialogRetry);

      answers.set(fundPath, { status: 403 });
      fireEvent.click(dialogRetry);

      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      const filter = view.getByRole("region", { name: "Fund filter" });
      await within(filter).findByText(/none are shown/i);
      expect(view.queryByText("Gina General")).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(filter.contains(document.activeElement)).toBe(true);
    });

    it("never presents all organization gifts as the answer for an invalid fundId=all", async () => {
      mockSearch = "funds=organization";
      answers.set(giftsPath, { ...generalGifts, fund: null });
      const view = renderFundPage();
      await view.findByText("Gina General");
      answers.set(`${giftsPath}?fundId=all`, { status: 400 });
      act(() => {
        routerReplaceMock("/contributions?fundId=all");
      });
      await view.findByText(/fund link isn’t valid/);
      expect(view.queryByText("Gina General")).toBeNull();
      expect(view.queryByText(/\$85\.00/)).toBeNull();
    });

    it("hands focus from the fund filter Retry notice on recovery without stealing focus moved elsewhere", async () => {
      const { view, retry } = await showRetainedGifts();
      retry.focus();
      expect(document.activeElement).toBe(retry);

      answers.set(fundPath, generalGifts);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(view.queryByRole("button", { name: "Retry" })).toBeNull(),
      );
      expect(document.activeElement).not.toBe(document.body);
      expect(
        view
          .getByRole("region", { name: "Fund filter" })
          .contains(document.activeElement),
      ).toBe(true);

      answers.set(fundPath, { status: 500 });
      await act(() => client.invalidateQueries(giftQueries));
      await view.findByRole("button", { name: "Retry" });

      const clear = view.getByRole("button", { name: "Clear fund filter" });
      clear.focus();
      expect(document.activeElement).toBe(clear);

      answers.set(fundPath, generalGifts);
      await act(() => client.invalidateQueries(giftQueries));
      await waitFor(() =>
        expect(view.queryByRole("button", { name: "Retry" })).toBeNull(),
      );
      expect(document.activeElement).toBe(clear);
    });

    it("switches the connected query to a second fund and disables it when the selection clears", async () => {
      const other = "aaaaaaaa-0000-4000-8000-00000000000b";
      const otherPath = `${giftsPath}?fundId=${other}`;
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, generalGifts);
      const view = renderFundPage();
      await expect(view.findByText("Gina General")).resolves.toBeTruthy();
      answers.set(otherPath, {
        ...generalGifts,
        fund: { ...generalGifts.fund, id: other, name: "Outreach" },
        donationIds: [MINA],
        giftCount: 1,
        netGivingCents: 2500,
      });
      act(() => {
        routerReplaceMock(`/contributions?fundId=${other}`);
      });
      await expect(view.findByText("Mina Missionary")).resolves.toBeTruthy();
      expect(view.queryByText("Gina General")).toBeNull();
      expect(fundReads).toEqual([fundPath, otherPath]);
      expect(observedFunds()).toEqual([{ key: other, active: true }]);

      act(() => {
        routerReplaceMock("/contributions");
      });
      await expect(view.findByText("Gina General")).resolves.toBeTruthy();
      expect(observedFunds()).toEqual([{ key: "all", active: false }]);
      expect(fundReads).toEqual([fundPath, otherPath]);
    });

    it("widens to every organization fund with the Organization funds chip", async () => {
      mockSearch = `fundId=${FUND}&status=completed`;
      answers.set(fundPath, generalGifts);

      const view = renderFundPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(fundReads).toEqual([fundPath]);
      answers.set(giftsPath, { ...generalGifts, fund: null });
      fireEvent.click(
        within(filter).getByRole("button", { name: "All organization funds" }),
      );
      expect(routerReplaceMock).toHaveBeenLastCalledWith(
        "/contributions?status=completed&funds=organization",
        { scroll: false },
      );
      await waitFor(() => {
        expect(fundReads.at(-1)).toBe(giftsPath);
        expect(observedFunds()).toEqual([{ key: "all", active: true }]);
      });
    });

    it("never adds currencies together for the Organization funds chip", async () => {
      mockSearch = "funds=organization";
      answers.set(giftsPath, {
        ...generalGifts,
        fund: null,
        donationIds: [GINA, PAUL, MINA],
        giftCount: 3,
        netGivingCents: null,
        currencies: ["eur", "usd"],
      });

      const view = renderFundPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      expect(filter.textContent).toContain("Organization funds");
      await waitFor(() =>
        expect(filter.textContent).toContain("can't be added together"),
      );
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
      answers.set(fundPath, {
        ...generalGifts,
        donationIds: [GINA, PAUL, "00000000-0000-4000-8000-0000000000f9"],
        giftCount: 3,
      });

      const view = renderFundPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      await waitFor(() =>
        expect(filter.textContent).toContain("Showing 2 of 3 gifts"),
      );
    });

    it("shows no gift at all when the fund's gifts can't be read", async () => {
      mockSearch = `fundId=${FUND}`;
      answers.set(fundPath, { status: 500 });

      const view = renderFundPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      await waitFor(() =>
        expect(filter.textContent).toMatch(/Couldn.t load this fund.s gifts/),
      );
      expect(view.getByRole("button", { name: "Monthly gifts" })).toBeTruthy();
      expect(view.queryByText("Gina General")).toBeNull();
      expect(view.queryByText("Mina Missionary")).toBeNull();
    });

    it("says a fund outside the organization's own funds isn't one", async () => {
      mockSearch = "fundId=aaaaaaaa-0000-4000-8000-000000000011";
      answers.set(`${giftsPath}?fundId=aaaaaaaa-0000-4000-8000-000000000011`, {
        status: 404,
      });

      const view = renderFundPage();
      const filter = await view.findByRole("region", { name: "Fund filter" });
      await waitFor(() =>
        expect(filter.textContent).toMatch(
          /isn.t one of your organization.s funds/,
        ),
      );
      expect(view.queryByText("Mina Missionary")).toBeNull();
    });
  });
});
