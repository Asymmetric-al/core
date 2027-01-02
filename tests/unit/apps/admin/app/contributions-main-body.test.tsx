// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}

import { readFileSync } from "node:fs";
// This test runs under the jsdom environment, whose global `URL` rewrites
// `file:` bases into the Vite dev server's `http://localhost/@fs/...` form;
// `readFileSync` then rejects that on Windows ("The URL must be of scheme
// file"). Alias Node's own `URL` so source-file reads use a real `file:` URL.
import { URL as NodeURL, fileURLToPath } from "node:url";

import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import {
  act,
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
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  ContributionBatchApiResponse,
  ContributionBatchStatus,
} from "@asym/api/admin/contribution-batches";
import type { ContributionGridRow as Contribution } from "@asym/api/admin/contributions/types";

const toastId: unknown = expect.any(Number);
let receiptHistory: typeof import("sonner").toast.getHistory;
let beforeBatch: number;

function receiptToasts() {
  return receiptHistory().slice(beforeBatch);
}

function receiptNotice(type: "success" | "warning" | "error", title: unknown) {
  return { type, title, id: toastId, dismissible: true };
}

const onBulkReceiptSuccessMock = vi.fn<() => void>();

const root = new NodeURL("../../../../../", import.meta.url);

const loadMainBodyModule = () =>
  import("../../../../../apps/admin/app/(app)/contributions/main-body");

type MainBodyModule = Awaited<ReturnType<typeof loadMainBodyModule>>;

type ContributionsMainBodyComponent = MainBodyModule["ContributionsMainBody"];

let ContributionsMainBody: ContributionsMainBodyComponent;
let forgetHeldBulkReceipt: MainBodyModule["forgetHeldBulkReceipt"];
let confirmDescriptor: PropertyDescriptor | undefined;
let cryptoDescriptor: PropertyDescriptor | undefined;
let customEventDescriptor: PropertyDescriptor | undefined;
let eventTargetDescriptor: PropertyDescriptor | undefined;
let windowConfirmDescriptor: PropertyDescriptor | undefined;

function readRepoFile(path: string) {
  return readFileSync(fileURLToPath(new NodeURL(path, root)), "utf-8");
}

function makeContribution(overrides: Partial<Contribution> = {}): Contribution {
  return {
    shared: {
      donationId: "00000000-0000-4000-8000-000000000001",
      amountCents: 10_000,
      currencyCode: "USD",
      giftDate: "2026-05-30T00:00:00.000Z",
      donorId: "donor_1",
      donorName: "Ada Lovelace",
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
    id: "00000000-0000-4000-8000-000000000001",
    donorId: "donor_1",
    donorName: "Ada Lovelace",
    donorEmail: "ada@example.com",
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
    status: "completed",
    subStatus: null,
    type: "One-time",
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
    stagedGiftId: "00000000-0000-4000-8000-000000000101",
    stagedGiftStatus: "posted",
    isLineBasedGift: true,
    stagedGiftReviewReason: null,
    crmPostStatus: null,
    annualStatementEligible: true,
    entryMethod: "api",
    reconciliationStatus: "unreconciled",
    transactionId: "pi_1",
    externalTransactionId: null,
    processorTransactionId: "pi_1",
    notes: null,
    notesPreview: null,
    isAnonymous: false,
    giverWithheld: false,
    ...overrides,
  };
}

function renderMainBody(rows: Contribution[]) {
  const view = render(
    <ContributionsMainBody
      data={rows}
      isLoading={false}
      onSelectContribution={vi.fn<() => void>()}
      onBulkReceiptSuccess={onBulkReceiptSuccessMock}
    />,
  );

  // Ctrl/Cmd+A on a row selects every gift across pages (shared grid
  // keyboard contract), so bulk actions act on all rendered fixtures.
  const firstPrimary = view.container.querySelector<HTMLElement>(
    "[data-grid-row-primary]",
  );

  if (firstPrimary) {
    firstPrimary.focus();
    fireEvent.keyDown(firstPrimary, { key: "a", ctrlKey: true });
  }

  return view;
}

const BULK_RECEIPTS_ACTION = "Send receipts…";

const CREATE_UNKNOWN =
  "The receipt batch may have been made, and some receipts may have been queued, but its answer couldn’t be read. Send again to continue the same batch: no second batch is made.";

const submittedBatch = z.looseObject({
  confirmationToken: z.string(),
  records: z.array(z.unknown()),
});

function sentTokens(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>) {
  return fetchMock.mock.calls
    .filter(([url]) => url === "/api/admin/contribution-batches")
    .map(([, init]) => {
      const body = init?.body;

      return submittedBatch.parse(JSON.parse(z.string().parse(body)));
    });
}

const persistedBatchId = "batch_9";

function makeBatchResponse(
  overrides: {
    status?: ContributionBatchStatus;
    processed?: number;
    succeeded?: number;
    skipped?: number;
    failed?: number;
    followUpTasksCreated?: number;
  } = {},
): ContributionBatchApiResponse {
  return {
    batch: {
      id: persistedBatchId,
      status: overrides.status ?? "complete",
      executionMode: "background",
      summary: {
        processed: overrides.processed ?? 0,
        succeeded: overrides.succeeded ?? 0,
        skipped: overrides.skipped ?? 0,
        failed: overrides.failed ?? 0,
        followUpTasksCreated: overrides.followUpTasksCreated ?? 0,
      },
    },
  };
}

function okBatchResponse(
  overrides: Parameters<typeof makeBatchResponse>[0] = {},
) {
  return Response.json(makeBatchResponse(overrides));
}

function stubBatchFetch() {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
    okBatchResponse({
      processed: 2,
      succeeded: 2,
    }),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

let tokenSequence = 0;

const randomUUID = vi.fn(() => {
  tokenSequence += 1;

  return tokenSequence === 1
    ? "confirmation-token"
    : `confirmation-token-${tokenSequence}`;
});

const abortSignal: unknown = expect.any(AbortSignal);

beforeEach(async () => {
  tokenSequence = 0;
  randomUUID.mockReset();
  // Vitest owns the jsdom Window; its document getter cannot be replaced.
  document.body.replaceChildren();
  confirmDescriptor = Object.getOwnPropertyDescriptor(globalThis, "confirm");
  cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  customEventDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "CustomEvent",
  );
  eventTargetDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "EventTarget",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => {
      throw new Error("Unexpected contribution request");
    }),
  );

  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
    window.setTimeout(frame, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) =>
    window.clearTimeout(id),
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  windowConfirmDescriptor =
    typeof window === "undefined"
      ? undefined
      : Object.getOwnPropertyDescriptor(window, "confirm");

  Object.defineProperty(globalThis, "confirm", {
    configurable: true,
    value: vi.fn(),
  });

  if (typeof window !== "undefined") {
    Object.defineProperty(window, "confirm", {
      configurable: true,
      value: vi.fn(),
    });
  }

  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      randomUUID,
    },
  });
  receiptHistory = (await import("sonner")).toast.getHistory;
  beforeBatch = receiptHistory().length;
  const mainBodyModule = await loadMainBodyModule();
  ContributionsMainBody = mainBodyModule.ContributionsMainBody;
  forgetHeldBulkReceipt = mainBodyModule.forgetHeldBulkReceipt;
});

afterEach(() => {
  cleanup();
  forgetHeldBulkReceipt();
  vi.clearAllMocks();

  if (confirmDescriptor) {
    Object.defineProperty(globalThis, "confirm", confirmDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "confirm");
  }

  if (cryptoDescriptor) {
    Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
  }

  if (customEventDescriptor) {
    Object.defineProperty(globalThis, "CustomEvent", customEventDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "CustomEvent");
  }

  if (eventTargetDescriptor) {
    Object.defineProperty(globalThis, "EventTarget", eventTargetDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "EventTarget");
  }

  vi.unstubAllGlobals();

  if (typeof window !== "undefined") {
    if (windowConfirmDescriptor) {
      Object.defineProperty(window, "confirm", windowConfirmDescriptor);
    } else {
      Reflect.deleteProperty(window, "confirm");
    }
  }
});

describe("staff monthly gifts", () => {
  const group = "10000000-0000-4000-8000-000000000001";
  const donor = "20000000-0000-4000-8000-000000000002";
  const caseId = "30000000-0000-4000-8000-000000000003";
  const first = "40000000-0000-4000-8000-000000000004";
  const second = "50000000-0000-4000-8000-000000000005";

  const gift = {
    group_id: group,
    donor_id: donor,
    donor_label: "Maria Chen",
    needs_proof: false,
    status: "active",
    revision: 3,
    ctrl_state: "managed",
    has_subscription: true,
    amount_cents: 2500,
    currency: "usd",
    giving_tz: "UTC",
    anchor_date: "2027-01-03",
    next_date: "2027-03-03",
    invoice_status: "paid",
    cases: [],
    lines: [
      {
        line_id: first,
        label: "General",
        amount_cents: 1500,
        is_fee_cover: false,
      },
      {
        line_id: second,
        label: "Education",
        amount_cents: 1000,
        is_fee_cover: false,
      },
    ],
  };

  const held = {
    ...gift,
    cases: [
      {
        case_id: caseId,
        kind: "amount_mismatch",
        expected_cents: 2500,
        paid_cents: 3000,
        currency: "usd",
        lines: gift.lines,
      },
    ],
  };

  const adopted = {
    outcome: "adopted",
    case_id: caseId,
    donation_id: "60000000-0000-4000-8000-000000000006",
    staged_gift_id: "70000000-0000-4000-8000-000000000007",
  };

  const page = (commitments: unknown[], nextCursor?: string) =>
    Response.json({ commitments, canCancel: true, canAdopt: true, nextCursor });

  function describedBy(control: HTMLElement) {
    const id = control.getAttribute("aria-describedby");

    return id ? document.querySelector(`[id="${id}"]`) : null;
  }

  async function open(fetchMock: typeof globalThis.fetch, donorId?: string) {
    vi.stubGlobal("fetch", fetchMock);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

    const { RecurringCommitmentsPanel } =
      await import("../../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel");

    render(
      <QueryClientProvider client={client}>
        <RecurringCommitmentsPanel donorId={donorId} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

    return client;
  }

  it("opens on the requested stops a follow-up links to, and shows every gift on request", async () => {
    const stopped = { ...gift, status: "stop_pending", stop_failed: true };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => page([stopped]));

    vi.stubGlobal("fetch", fetchMock);

    const { RecurringCommitmentsPanel } =
      await import("../../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel");

    const onViewChange = vi.fn<(view: "all" | null) => void>();

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

    const panel = (view: "stopping" | "all" | null) => (
      <QueryClientProvider client={client}>
        <RecurringCommitmentsPanel view={view} onViewChange={onViewChange} />
      </QueryClientProvider>
    );

    const { rerender } = render(panel(null));
    expect(fetchMock).not.toHaveBeenCalled();

    rerender(panel("stopping"));
    await expect(screen.findByText("Stop failed")).resolves.toBeTruthy();
    expect(screen.getByText("Showing only requested stops.")).toBeTruthy();
    expect(fetchMock.mock.lastCall?.[0]).toBe(
      "/api/admin/recurring?status=stop_pending",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Show all monthly gifts" }),
    );
    expect(onViewChange).toHaveBeenLastCalledWith("all");

    rerender(panel("all"));
    await waitFor(() =>
      expect(fetchMock.mock.lastCall?.[0]).toBe("/api/admin/recurring"),
    );
    expect(screen.queryByText("Showing only requested stops.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    expect(onViewChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText("Stop failed")).toBeNull();
  });

  it("shows staff a recorded stop that Core cannot send to the provider", async () => {
    const pending = {
      ...gift,
      ctrl_state: "control_lost",
      status: "stop_pending",
      stop_failed: false,
      next_date: null,
    };

    await open(vi.fn<typeof fetch>().mockResolvedValueOnce(page([pending])));
    await expect(screen.findByText("Stop pending")).resolves.toBeTruthy();
    expect(screen.getByText(/recorded.*cannot send/i)).toBeTruthy();
    expect(screen.getByText(/payments may continue/i)).toBeTruthy();
    expect(
      screen.queryByText(/until the payment provider confirms/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry stop" })).toBeNull();
  });

  it("says on the card that a named giver asked to be anonymous, and only then", async () => {
    const ids = [1, 2, 3, 4].map(
      (n) => `10000000-0000-4000-8000-00000000000${n}`,
    );

    await open(
      vi.fn<typeof fetch>().mockResolvedValueOnce(
        page([
          { ...gift, group_id: ids[0], is_anonymous: true },
          { ...gift, group_id: ids[1], is_anonymous: false },
          {
            ...gift,
            group_id: ids[2],
            donor_id: null,
            donor_label: null,
            is_anonymous: null,
          },
          { ...gift, group_id: ids[3] },
        ]),
      ),
    );

    const marked = await screen.findByRole("group", {
      name: new RegExp(`Maria Chen.*${ids[0]}`),
    });

    expect(within(marked).getByText("Asked to be anonymous")).toBeTruthy();
    expect(screen.getAllByText("Asked to be anonymous")).toHaveLength(1);
    expect(
      screen.getByRole("group", {
        name: new RegExp(`Donor not shown.*${ids[2]}`),
      }),
    ).toBeTruthy();
  });

  it("marks a quarantined gift as view only even when a payment needs review", async () => {
    const quarantined = { ...held, ctrl_state: "quarantined" };

    await open(
      vi.fn<typeof fetch>().mockResolvedValueOnce(page([quarantined])),
    );
    await expect(screen.findByText("View only")).resolves.toBeTruthy();
    expect(screen.getByText(/Paid amount differs/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adopt as gift" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel monthly gift" }),
    ).toBeNull();
  });

  it("keeps live monthly controls out of the sample contributions body", () => {
    renderMainBody([makeContribution()]);
    expect(screen.queryByRole("button", { name: "Monthly gifts" })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the pending row and keeps polling through a transient 503 (ISM-04)", async () => {
    const pending = { ...gift, status: "pending", has_subscription: false };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([pending]))
      .mockResolvedValueOnce(
        Response.json({ error: "Transient" }, { status: 503 }),
      )
      .mockResolvedValueOnce(page([{ ...gift, status: "active" }]));

    const client = await open(fetchMock);
    await screen.findByText(/Maria Chen/);
    expect(screen.getByText("Starting")).toBeTruthy();

    await client.refetchQueries();
    await screen.findByText(/may be out of date/i);
    expect(screen.getByText(/Maria Chen/)).toBeTruthy();
    expect(screen.getByText("Starting")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Retry refreshing monthly gifts" }),
    );
    await waitFor(() => {
      expect(screen.queryByText(/may be out of date/i)).toBeNull();
    });
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("keeps refusal distinct from a successful empty read and retries", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: "Active assignment required" }, { status: 403 }),
      )
      .mockResolvedValueOnce(page([]));

    await open(fetchMock);
    await expect(
      screen.findByText("Active assignment required"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("No monthly gifts.")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry loading monthly gifts" }),
    );
    await expect(screen.findByText("No monthly gifts.")).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  const hint =
    "Gifts marked “Unverified donor” or “Donor not shown” aren’t listed on this record. Look in Contributions or CRM Relationships.";

  it.each([true, false])(
    "gives one answer on a donor's record with nothing to show, for a reader who may act %s",
    async (mayAct) => {
      await open(
        vi.fn<typeof fetch>().mockResolvedValueOnce(
          Response.json({
            commitments: [],
            canCancel: mayAct,
            canAdopt: mayAct,
          }),
        ),
        donor,
      );
      await expect(
        screen.findByText(`No monthly gifts to show for this donor. ${hint}`),
      ).resolves.toBeTruthy();
    },
  );

  it("adds only the hint below the gifts on a donor's record", async () => {
    await open(
      vi.fn<typeof fetch>().mockResolvedValueOnce(page([gift])),
      donor,
    );

    const card = await screen.findByText(/Maria Chen/);
    const note = screen.getByText(hint);

    expect(
      card.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/No monthly gifts/)).toBeNull();
  });

  it("keeps the hint out of the organization's list", async () => {
    await open(vi.fn<typeof fetch>().mockResolvedValueOnce(page([gift])));
    await expect(screen.findByText(/Maria Chen/)).resolves.toBeTruthy();
    expect(screen.queryByText(/listed on this record/)).toBeNull();
  });

  it("keeps the wording of an empty older page and the hint on a donor's record", async () => {
    await open(
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page([gift], group))
        .mockResolvedValueOnce(page([])),
      donor,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Older gifts" }));
    await expect(
      screen.findByText(`No older monthly gifts. ${hint}`),
    ).resolves.toBeTruthy();
  });

  it("identifies otherwise identical commitments and carries the donor filter to older gifts", async () => {
    const older = "10000000-0000-4000-8000-000000000009";

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([gift], group))
      .mockResolvedValueOnce(
        page([{ ...gift, group_id: older, has_failed_invoice: true }]),
      );

    await open(fetchMock, donor);

    const current = await screen.findByRole("group", {
      name: new RegExp(`Maria Chen.*${group}`),
    });

    const cancel = within(current).getByRole("button", {
      name: "Cancel monthly gift",
    });

    expect(describedBy(cancel)?.textContent).toContain(group);
    fireEvent.click(screen.getByRole("button", { name: /older gifts/i }));

    const earlier = await screen.findByRole("group", {
      name: new RegExp(older),
    });

    expect(within(earlier).getByText(/earlier payment failed/i)).toBeTruthy();
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `/api/admin/recurring?donorId=${donor}&after=${group}`,
    );
    expect(screen.queryByRole("button", { name: /older gifts/i })).toBeNull();
    expect(screen.queryByText("Last payment failed")).toBeNull();
  });

  it("can record money already collected after losing provider control, and offers only a recorded stop, never a sent cancellation", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([{ ...held, ctrl_state: "control_lost" }]));

    await open(fetchMock);
    await expect(
      screen.findByText("Can’t stop payments here"),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("button", { name: "Adopt as gift" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Cancel monthly gift" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Record stop" })).toBeTruthy();
    expect(
      screen.getByText(/sends nothing to the payment provider/i),
    ).toBeTruthy();
  });

  it("records a staff stop on a gift Core no longer controls and says the provider may keep charging", async () => {
    const lost = { ...gift, ctrl_state: "control_lost" };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([lost]))
      .mockResolvedValueOnce(
        Response.json({
          result: {
            outcome: "stop_recorded",
            group_id: group,
            status: "stop_pending",
            revision: 4,
            op_id: "10000000-0000-4000-8000-000000000077",
          },
        }),
      )
      .mockResolvedValueOnce(
        page([
          { ...lost, status: "stop_pending", stop_failed: false, revision: 4 },
        ]),
      );

    await open(fetchMock);
    await screen.findByRole("button", { name: "Record stop" });
    fireEvent.change(screen.getByLabelText("Reason to stop"), {
      target: { value: "Guest phoned the office" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record stop" }));

    await waitFor(() => {
      expect(
        receiptToasts().some(
          (entry) =>
            "type" in entry &&
            entry.type === "success" &&
            /stop recorded.*cannot send.*payments may continue/i.test(
              z.string().parse(entry.title),
            ),
        ),
      ).toBe(true);
    });

    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `/api/admin/recurring/${group}/cancel`,
    );
    const body = z.string().parse(fetchMock.mock.calls[1]?.[1]?.body);
    expect(JSON.parse(body)).toEqual({
      reason: "Guest phoned the office",
      revision: 3,
    });
    await expect(screen.findByText("Stop pending")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record stop" })).toBeNull();
    expect(
      receiptToasts().some(
        (entry) =>
          "title" in entry &&
          /until the provider confirms/i.test(z.string().parse(entry.title)),
      ),
      "a recorded stop is never announced as sent to the provider",
    ).toBe(false);
  });

  it("withholds cancellation until a pending gift has a current subscription", async () => {
    const preparing = {
      ...gift,
      status: "pending",
      has_subscription: false,
      next_date: null,
    };

    const ready = {
      ...preparing,
      group_id: "10000000-0000-4000-8000-000000000019",
      has_subscription: true,
    };

    await open(
      vi.fn<typeof fetch>().mockResolvedValueOnce(page([preparing, ready])),
    );

    const preparingGroup = await screen.findByRole("group", {
      name: new RegExp(group),
    });

    const readyGroup = screen.getByRole("group", {
      name: new RegExp(ready.group_id),
    });

    expect(
      within(preparingGroup).queryByRole("button", {
        name: "Cancel monthly gift",
      }),
    ).toBeNull();
    expect(
      within(preparingGroup).getByText(/cancel.*once.*setup/i),
    ).toBeTruthy();
    expect(
      within(readyGroup).getByRole("button", { name: "Cancel monthly gift" }),
    ).toBeTruthy();
  });

  it("refreshes a pending amount until the confirmed amount changes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    try {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page([{ ...gift, amount_change: "pending" }]))
        .mockImplementation(async () =>
          page([
            {
              ...gift,
              amount_cents: 3100,
              lines: [{ ...gift.lines[0], amount_cents: 2100 }, gift.lines[1]],
            },
          ]),
        );

      await open(fetchMock);
      await screen.findByText(/Amount change pending/);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      await expect(
        screen.findByText(/[$]31[.]00 a month/),
      ).resolves.toBeTruthy();
      expect(screen.queryByText(/Amount change pending/)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rereads a pending stop until the provider fails, then offers retry without polling further", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    try {
      const pending = { ...gift, status: "stop_pending", next_date: null };

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page([pending]))
        .mockImplementation(async () =>
          page([{ ...pending, stop_failed: true }]),
        );

      await open(fetchMock);
      await screen.findByText("Stop pending");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      await expect(
        screen.findByRole("button", { name: "Retry stop" }),
      ).resolves.toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  function enter(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }

  const coveredLines = [
    { ...gift.lines[0], amount_cents: 5000 },
    {
      line_id: second,
      label: "Processing Fee Fund",
      amount_cents: 210,
      is_fee_cover: true,
    },
  ];

  const covered = {
    ...gift,
    amount_cents: 5210,
    lines: coveredLines,
    cases: [
      {
        ...held.cases[0],
        expected_cents: 5180,
        paid_cents: 5080,
        lines: coveredLines,
      },
    ],
  };

  it("shows the collected processing fee as fixed and submits only the balance to the ordinary destination", async () => {
    const fee = { line_id: second, amount_cents: 180 };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        page([
          { ...covered, cases: [{ ...covered.cases[0], fee_cover: fee }] },
        ]),
      )
      .mockResolvedValueOnce(Response.json({ result: adopted }))
      .mockResolvedValueOnce(page([gift]));

    await open(fetchMock);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    expect(screen.queryByLabelText(/Amount for Processing/)).toBeNull();
    expect(
      screen.getByText(
        "The processing fee is fixed at $1.80 for this payment.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Amount for General").getAttribute("value"),
    ).toBe("49.00");
    enter("Reason to adopt", "Checked invoice");
    enter("Amount for General", "50.80");
    fireEvent.click(submit);
    expect((await screen.findByRole("alert")).textContent).toContain("$49.00");
    expect(fetchMock).toHaveBeenCalledOnce();
    enter("Amount for General", "49");
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const body = z.string().parse(fetchMock.mock.calls[1]?.[1]?.body);
    expect(JSON.parse(body)).toEqual({
      lines: [{ line_id: first, amount_cents: 4900 }, fee],
      reason: "Checked invoice",
    });
  });

  it.each([
    ["legacy", undefined],
    ["unverified", "unverified"],
    ["wrong line", { line_id: first, amount_cents: 180 }],
    ["no ordinary balance", { line_id: second, amount_cents: 5080 }],
  ] as const)(
    "keeps %s processing fee in review without offering adoption",
    async (_, fee) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        page([
          {
            ...covered,
            cases: [{ ...covered.cases[0], fee_cover: fee }],
          },
        ]),
      );

      await open(fetchMock);
      await screen.findByText(/paid \$50\.80/i);
      expect(
        screen.queryByRole("button", { name: "Adopt as gift" }),
      ).toBeNull();
      expect(
        screen.getByText(
          "The processing fee could not be checked. This payment stays in review.",
        ),
      ).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("offers the destinations the payment was collected for, not the ones the gift has now", async () => {
    const moved = {
      ...held,
      lines: [{ ...gift.lines[0], label: "New Well" }],
    };

    const result = {
      ...adopted,
      outcome: "allocation_conflict",
      recorded_lines: [{ line_id: first, amount_cents: 3000 }],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([moved]))
      .mockResolvedValueOnce(
        Response.json(
          { error: "Payment already adopted.", result },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(page([{ ...moved, cases: [] }]));

    await open(fetchMock);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    expect(screen.queryByLabelText("Amount for New Well")).toBeNull();
    enter("Reason to adopt", "Checked invoice");
    enter("Amount for General", "30");
    enter("Amount for Education", "");
    fireEvent.click(submit);
    await expect(
      screen.findByText(/Recorded allocation.*General \$30\.00/),
    ).resolves.toBeTruthy();
    const body = z.string().parse(fetchMock.mock.calls[1]?.[1]?.body);
    expect(JSON.parse(body)).toMatchObject({
      lines: [{ line_id: first, amount_cents: 3000 }],
    });
  });

  it("keeps a payment in review when its destinations were not sent", async () => {
    const unread = { ...held, cases: [{ ...held.cases[0], lines: undefined }] };

    await open(vi.fn<typeof fetch>().mockResolvedValueOnce(page([unread])));
    await expect(
      screen.findByText(/destinations of this payment could not be read/i),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adopt as gift" })).toBeNull();
  });

  it("links amount errors, checks the total, omits an excluded line and refreshes the hub after adoption", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([held]))
      .mockResolvedValueOnce(Response.json({ result: adopted }))
      .mockResolvedValueOnce(page([gift]));

    const client = await open(fetchMock);
    const list = ["admin", "contributions", "page"];
    const attention = ["admin", "mission-control", "needs-attention", "tenant"];
    client.setQueryData(list, []);
    client.setQueryData(attention, []);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    enter("Reason to adopt", "Donor confirmed");
    fireEvent.click(submit);
    const field = screen.getByLabelText("Amount for General");
    await waitFor(() =>
      expect(field.getAttribute("aria-invalid")).toBe("true"),
    );

    const error = describedBy(field);

    expect(error?.textContent).toMatch(/\$30\.00/);
    expect(error?.getAttribute("role")).toBe("alert");
    expect(fetchMock).toHaveBeenCalledOnce();
    enter("Amount for General", "30");
    enter("Amount for Education", "0");
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const body = z.string().parse(fetchMock.mock.calls[1]?.[1]?.body);
    expect(JSON.parse(body)).toEqual({
      lines: [{ line_id: first, amount_cents: 3000 }],
      reason: "Donor confirmed",
    });
    expect(client.getQueryState(list)?.isInvalidated).toBe(true);
    expect(client.getQueryState(attention)?.isInvalidated).toBe(true);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Adopt as gift" }),
      ).toBeNull(),
    );
  });

  it("refreshes an unknown result once and distinguishes a matching retry from a new gift", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([held]))
      .mockRejectedValueOnce(new Error("Reply lost"))
      .mockResolvedValueOnce(page([held]))
      .mockResolvedValueOnce(
        Response.json({ result: { ...adopted, outcome: "already_adopted" } }),
      )
      .mockResolvedValueOnce(page([gift]));

    await open(fetchMock);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    enter("Reason to adopt", "Confirmed by phone");
    enter("Amount for General", "");
    enter("Amount for Education", "30");
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const retry = await screen.findByRole("button", { name: "Adopt as gift" });
    expect(screen.getByRole("alert").textContent).toMatch(
      /may have been made/i,
    );
    expect(
      receiptToasts().filter(
        (item) => "type" in item && item.type === "success",
      ),
    ).toHaveLength(0);
    fireEvent.click(retry);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    const originalBody = z.string().parse(fetchMock.mock.calls[1]?.[1]?.body);
    expect(fetchMock.mock.calls[3]?.[1]?.body).toBe(originalBody);
    expect(receiptToasts()).toContainEqual(
      receiptNotice("success", expect.stringMatching(/already adopted/i)),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the original split visible after refreshing a conflicting adoption", async () => {
    const result = {
      ...adopted,
      outcome: "allocation_conflict",
      recorded_lines: [
        { line_id: first, amount_cents: 1200 },
        { line_id: second, amount_cents: 1800 },
      ],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([held]))
      .mockResolvedValueOnce(
        Response.json(
          { error: "Payment already adopted.", result },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(page([gift]));

    await open(fetchMock);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    enter("Reason to adopt", "Donor confirmed");
    enter("Amount for General", "20");
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Adopt as gift" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("alert").textContent).toMatch(
      /already.*General.*\$12\.00.*Education.*\$18\.00/i,
    );
    expect(
      receiptToasts().filter(
        (item) => "type" in item && item.type === "success",
      ),
    ).toHaveLength(0);
  });

  it("names the processing fee in the split that was already recorded", async () => {
    const fee = { line_id: second, amount_cents: 180 };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        page([
          { ...covered, cases: [{ ...covered.cases[0], fee_cover: fee }] },
        ]),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            error: "Payment already adopted.",
            result: {
              ...adopted,
              outcome: "allocation_conflict",
              recorded_lines: [{ line_id: first, amount_cents: 4900 }, fee],
            },
          },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(page([gift]));

    await open(fetchMock);
    const submit = await screen.findByRole("button", { name: "Adopt as gift" });
    enter("Reason to adopt", "Donor confirmed");
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "General $49.00, Processing fee $1.80.",
      ),
    );
  });
});

describe("ContributionsMainBody bulk receipt confirmation", () => {
  it("opens an app dialog instead of calling native confirm", async () => {
    const view = renderMainBody([
      makeContribution(),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        stagedGiftId: null,
      }),
    ]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
    await expect(view.findByRole("alertdialog")).resolves.toBeTruthy();
    expect(view.getByText("Send receipts?")).toBeTruthy();
    expect(
      view.getByText(
        "Sends a receipt for each ready gift among 2 selected contributions.",
      ),
    ).toBeTruthy();
    expect(view.getByText("Selected contributions")).toBeTruthy();
    expect(view.getByText("Ready to send")).toBeTruthy();
    // Plain words for gifts the batch cannot receipt, not an internal id.
    expect(view.getByText("Will be skipped")).toBeTruthy();
    expect(view.queryByText(/staged gift id/i)).toBeNull();
  });

  it("cancels without posting the batch", async () => {
    const fetchMock = stubBatchFetch();
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(view.queryByRole("alertdialog")).toBeNull();
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the existing contribution batch payload when confirmed", async () => {
    const fetchMock = stubBatchFetch();

    const rows = [
      makeContribution(),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        receiptStatus: "failed",
        stagedGiftId: null,
      }),
    ];

    const firstGift = rows[0];
    assert.isDefined(firstGift);
    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-batches",
        {
          body: JSON.stringify({
            actionType: "resend_receipt",
            confirmationToken: "confirmation-token",
            reason: "Bulk receipt resend requested from Contribution Hub.",
            // Only gifts the server would receipt are sent; the dialog
            // already listed the rest as skipped.
            records: [firstGift].map((row) => ({
              id: row.id,
              receiptStatus: row.receiptStatus,
              stagedGiftId: row.stagedGiftId,
            })),
          }),
          cache: "no-store",
          credentials: "same-origin",
          headers: new Headers({ "content-type": "application/json" }),
          method: "POST",
          signal: abortSignal,
        },
      );
    });
    expect(
      Object.fromEntries(new Headers(fetchMock.mock.calls[0]?.[1]?.headers)),
    ).toEqual({
      "content-type": "application/json",
    });
    expect(receiptToasts()).toContainEqual(
      receiptNotice("success", "Queued 2 receipts."),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("counts a gift whose payment has not completed as skipped, with the server's reason", async () => {
    const fetchMock = stubBatchFetch();

    const rows = [
      makeContribution(),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        status: "pending",
        stagedGiftId: "00000000-0000-4000-8000-000000000102",
      }),
    ];

    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await view.findByRole("alertdialog");

    const readyValue = view.getByText("Ready to send").nextElementSibling;
    const skippedValue = view.getByText("Will be skipped").nextElementSibling;
    expect(readyValue?.textContent).toBe("1");
    expect(skippedValue?.textContent).toBe("1");
    expect(dialog.textContent).toContain("The payment is not completed yet.");

    // Each reason reads as a skip, with a counted noun, not a bare number.
    const reasons = within(dialog).getByRole("list", {
      name: "Skipped, and why",
    });

    expect(within(dialog).getByText("Skipped, and why")).toBeTruthy();
    expect(within(reasons).getByRole("listitem").textContent).toBe(
      "The payment is not completed yet.1 gift",
    );

    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-batches",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const body = z.string().parse(fetchMock.mock.calls[0]?.[1]?.body);
    const firstGift = rows[0];
    assert.isDefined(firstGift);
    expect(JSON.parse(z.string().parse(body))).toHaveProperty("records", [
      expect.objectContaining({ id: firstGift.id }),
    ]);
  });

  it("does not resend a receipt that was already sent unless the admin opts in", async () => {
    const fetchMock = stubBatchFetch();

    const rows = [
      makeContribution(),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        receiptStatus: "sent",
        receiptSent: true,
        stagedGiftId: "00000000-0000-4000-8000-000000000102",
      }),
    ];

    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await view.findByRole("alertdialog");

    expect(
      view.getByText("Ready to send").nextElementSibling?.textContent,
    ).toBe("1");
    expect(view.getByText("Already sent").nextElementSibling?.textContent).toBe(
      "1",
    );
    expect(
      view.getByText("Will be skipped").nextElementSibling?.textContent,
    ).toBe("0");

    const resend = view.getByRole("checkbox", {
      name: /send another copy for 1 gift that already has a receipt/i,
    });

    expect(resend.getAttribute("aria-checked")).toBe("false");
    // One gift, one donor.
    expect(dialog.textContent).toContain(
      "If ticked, this donor will get a second copy.",
    );
    expect(dialog.textContent).not.toContain("these donors");

    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-batches",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const body = z.string().parse(fetchMock.mock.calls[0]?.[1]?.body);
    const firstGift = rows[0];
    assert.isDefined(firstGift);
    expect(JSON.parse(z.string().parse(body))).toHaveProperty("records", [
      expect.objectContaining({ id: firstGift.id }),
    ]);
  });

  it("omits an unresolved receipt copy from a confirmed bulk resend", async () => {
    const fetchMock = stubBatchFetch();
    const accepted = "11111111-1111-4111-8111-111111111117";
    const unknown = "11111111-1111-4111-8111-111111111118";

    const sent = makeContribution({
      receiptStatus: "sent",
      receiptSent: true,
      receiptState: {
        state: "sent",
        factsVersion: 2,
        receiptNumber: 7,
        attemptedAt: null,
        nextAttemptAt: null,
        reason: null,
        attemptId: accepted,
      },
    });

    const unresolved = makeContribution({
      id: "00000000-0000-4000-8000-000000000002",
      stagedGiftId: "00000000-0000-4000-8000-000000000102",
      receiptStatus: "sent",
      receiptSent: true,
      receiptState: {
        state: "unknown",
        factsVersion: 2,
        receiptNumber: 8,
        attemptedAt: null,
        nextAttemptAt: null,
        reason: "outcome_unknown",
        attemptId: unknown,
        previouslyAccepted: true,
      },
    });

    const view = renderMainBody([sent, unresolved]);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    const dialog = await view.findByRole("alertdialog");

    expect(within(dialog).getByText(/delivery unknown/i)).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("checkbox", {
        name: /send another copy for 1 gift that already has a receipt/i,
      }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Resend receipts" }),
    );
    await waitFor(() => expect(sentTokens(fetchMock)).toHaveLength(1));
    expect(sentTokens(fetchMock)[0]?.records).toEqual([
      expect.objectContaining({
        id: sent.id,
        expectedFactsVersion: 2,
        resendOf: accepted,
      }),
    ]);
  });

  it("includes the reviewed receipt and version once the admin chooses to resend it", async () => {
    const fetchMock = stubBatchFetch();
    const parent = "11111111-1111-4111-8111-111111111119";

    const rows = [
      makeContribution({
        receiptState: {
          state: "sent",
          factsVersion: 2,
          receiptNumber: 7,
          attemptedAt: null,
          nextAttemptAt: null,
          reason: null,
          attemptId: parent,
        },
        receiptStatus: "sent",
        receiptSent: true,
      }),
    ];

    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    // Nothing new to send until the admin opts in to the resend.
    const blocked = await view.findByRole("button", {
      name: "No new receipts to send",
    });

    expect(blocked).toHaveProperty("disabled", true);
    // With nothing ready, the only possible send is another copy, so the
    // dialog asks about a resend and does not promise a first receipt.
    const dialog = view.getByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "Resend receipts?" }),
    ).toBeTruthy();
    expect(dialog.textContent).not.toContain("Send receipts?");
    expect(dialog.textContent).not.toContain("ready gift");
    expect(dialog.textContent).toContain(
      "1 of 1 selected contribution already has a receipt, and none need a first one. Tick the box below to send another copy.",
    );

    fireEvent.click(
      view.getByRole("checkbox", {
        name: /send another copy for 1 gift that already has a receipt/i,
      }),
    );
    expect(dialog.textContent).toContain(
      "Sends another copy of the receipt for the 1 gift that already has one.",
    );
    fireEvent.click(view.getByRole("button", { name: "Resend receipts" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/contribution-batches",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const body = z.string().parse(fetchMock.mock.calls[0]?.[1]?.body);
    const firstGift = rows[0];
    assert.isDefined(firstGift);
    expect(JSON.parse(z.string().parse(body))).toHaveProperty("records", [
      expect.objectContaining({
        id: firstGift.id,
        expectedFactsVersion: 2,
        resendOf: parent,
      }),
    ]);
  });

  it("does not claim skipped gifts need no first receipt when only resends are possible", async () => {
    stubBatchFetch();

    const rows = [
      makeContribution({
        receiptStatus: "sent",
        receiptSent: true,
      }),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        stagedGiftId: null,
      }),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000003",
        stagedGiftId: null,
      }),
    ];

    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await view.findByRole("alertdialog");

    expect(
      within(dialog).getByRole("heading", { name: "Resend receipts?" }),
    ).toBeTruthy();
    expect(
      view.getByText("Will be skipped").nextElementSibling?.textContent,
    ).toBe("2");
    // The skipped gifts have no receipt, so the dialog must not say none
    // of the selection needs a first one.
    expect(dialog.textContent).not.toContain("none need a first one");
    expect(dialog.textContent).toContain(
      "1 of 3 selected contributions already has a receipt, and none of the others can be sent a first receipt. Tick the box below to send another copy.",
    );
  });

  it("guards duplicate submission while the batch request is pending", async () => {
    let resolveFetch: (value: unknown) => void = () => {};

    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    const sendButton = await view.findByRole("button", {
      name: "Send receipts",
    });

    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    fireEvent.click(sendButton);
    expect(fetchMock).toHaveBeenCalledOnce();

    await act(async () => {
      resolveFetch(okBatchResponse({ processed: 1, succeeded: 1 }));
    });
  });

  it("does not submit when no selected rows have staged gift ids", async () => {
    const fetchMock = stubBatchFetch();

    const view = renderMainBody([
      makeContribution({ stagedGiftId: null }),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        stagedGiftId: null,
      }),
    ]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    const disabledAction = await view.findByRole("button", {
      name: "No eligible receipts",
    });

    expect(disabledAction).toHaveProperty("disabled", true);
    fireEvent.click(disabledAction);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes the old native confirm source from the bulk receipt path", () => {
    const source = readRepoFile(
      "apps/admin/app/(app)/contributions/main-body.tsx",
    );

    expect(source).not.toContain("window.confirm");
    expect(source).not.toContain("confirm(");
    expect(source).not.toContain("Send receipts for");
  });

  it("notifies the page after a successful bulk receipt batch so shared queries refresh", async () => {
    stubBatchFetch();
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 2 receipts."),
      );
    });
    // The page wires this to invalidateContributionOperationQueries
    // (ADR-CD-032) so the table and needs-attention panel reload.
    expect(onBulkReceiptSuccessMock).toHaveBeenCalledOnce();
  });

  it("does not signal bulk receipt success when the batch request fails", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json(
        { error: "Batch rejected." },
        {
          status: 409,
          headers: { [ROUTE_REFUSAL_HEADER]: "1" },
        },
      ),
    );

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("error", "Batch rejected."),
      );
    });
    expect(onBulkReceiptSuccessMock).not.toHaveBeenCalled();
  });

  it("reports the terminal batch counts and refreshes the page after the single request", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      okBatchResponse({
        processed: 30,
        succeeded: 29,
        failed: 1,
        followUpTasksCreated: 1,
      }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 29 receipts; 1 failed."),
      );
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onBulkReceiptSuccessMock).toHaveBeenCalledOnce();
  });

  it("sends the batch and its retry through the own-API wrapper, so each carries the document's scope (WP2b, AL-2675)", async ({
    onTestFinished,
  }) => {
    const scope = {
      userId: "00000000-0000-4000-8000-0000000000a1",
      tenantId: "00000000-0000-4000-8000-000000000002",
      assignmentId: "00000000-0000-4000-8000-000000000102",
      addressPrefix: "/hope",
    };

    const originalUrl = window.location.href;
    onTestFinished(() => {
      window.history.replaceState(null, "", originalUrl);
      vi.resetModules();
    });

    const { DocumentScopeProvider } =
      await import("@asym/database/document-scope");

    window.history.replaceState(null, "", scope.addressPrefix);
    render(<DocumentScopeProvider scope={scope}>{null}</DocumentScopeProvider>);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 30, succeeded: 30 }));

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 30 receipts."),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/api/admin/contribution-batches",
      "/api/admin/contribution-batches",
    ]);

    const claims = {
      "x-asym-tenant": scope.tenantId,
      "x-asym-assignment": scope.assignmentId,
    };

    expect(
      fetchMock.mock.calls.map(([, init]) =>
        Object.fromEntries(new Headers(init?.headers)),
      ),
    ).toEqual([
      { ...claims, "content-type": "application/json" },
      { ...claims, "content-type": "application/json" },
    ]);
  });

  it("sends a batch answered as still running again with the same confirmation, so the server finishes that batch instead of making another", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(okBatchResponse({ status: "running" }))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const gift = makeContribution();
    const view = renderMainBody([gift]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });
    expect(randomUUID).toHaveBeenCalledOnce();
    const requests = sentTokens(fetchMock);
    expect(requests[0]?.records).toEqual([
      {
        id: gift.id,
        receiptStatus: gift.receiptStatus,
        stagedGiftId: gift.stagedGiftId,
      },
    ]);
    expect(requests[1]).toEqual(requests[0]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    for (const [path, init] of fetchMock.mock.calls) {
      expect(path).toBe("/api/admin/contribution-batches");
      expect(init).toMatchObject({
        cache: "no-store",
        credentials: "same-origin",
        method: "POST",
        signal: abortSignal,
      });
    }

    const tokens = requests.map(({ confirmationToken }) => confirmationToken);

    expect(tokens).toEqual(["confirmation-token", "confirmation-token"]);
  });

  it("retries a lost batch request with the same confirmation token, so the server returns the batch it already made", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });

    const tokens = sentTokens(fetchMock).map(
      ({ confirmationToken }) => confirmationToken,
    );

    expect(tokens).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "11111111-1111-4111-8111-111111111111",
    ]);
  });

  it("replays the submitted batch unchanged when its gift leaves the list after a lost answer", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const gift = makeContribution();
    const view = renderMainBody([gift]);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await view.findByText(CREATE_UNKNOWN);
    view.rerender(
      <ContributionsMainBody
        data={[]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    const [first, replay] = sentTokens(fetchMock);
    expect(first?.records).toEqual([expect.objectContaining({ id: gift.id })]);
    expect(replay).toEqual(first);
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("locks the resend choice once the batch may be saved, so a retry sends what the dialog shows", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);

    const view = renderMainBody([
      makeContribution({ receiptStatus: "sent", receiptSent: true }),
    ]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));

    const resendName =
      /send another copy for 1 gift that already has a receipt/i;

    fireEvent.click(await view.findByRole("checkbox", { name: resendName }));
    fireEvent.click(view.getByRole("button", { name: "Resend receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });

    // The saved batch already holds the resend, so the choice can no
    // longer change and the dialog says why.
    const resend = view.getByRole("checkbox", { name: resendName });
    expect(resend.getAttribute("aria-checked")).toBe("true");
    expect(resend.getAttribute("aria-disabled")).toBe("true");
    expect(view.getByRole("alertdialog").textContent).toContain(
      "This batch may already be saved with this choice",
    );
    fireEvent.click(resend);
    expect(resend.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(view.getByRole("button", { name: "Resend receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const sent = sentTokens(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it.each([
    ["an unreadable answer", Response.json({})],
    ["a 5xx answer", Response.json({ error: "Bad gateway." }, { status: 502 })],
    ["no answer", new Error("Connection lost.")],
    [
      "a running batch with no next step (red: cached, and every retry failed without a request)",
      okBatchResponse({ status: "running" }),
    ],
    [
      "a 4xx without the route's words (red: taken as a refusal)",
      Response.json({}, { status: 400 }),
    ],
    [
      "a gateway's JSON 429 with words, which the route never marked (red: taken as a refusal, so the next send made a second batch)",
      Response.json(
        { error: "Too many requests", source: "gateway" },
        { status: 429 },
      ),
    ],
  ])(
    "says the batch may have been made, never that the send failed, after %s to the create request",
    async (_, firstAnswer) => {
      const fetchMock = vi.fn<typeof fetch>();

      if (firstAnswer instanceof Error) {
        fetchMock.mockRejectedValueOnce(firstAnswer);
      } else {
        fetchMock.mockResolvedValueOnce(firstAnswer);
      }

      fetchMock.mockResolvedValueOnce(
        okBatchResponse({ processed: 1, succeeded: 1 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const view = renderMainBody([makeContribution()]);

      fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
      fireEvent.click(
        await view.findByRole("button", { name: "Send receipts" }),
      );

      await waitFor(() => {
        expect(receiptToasts()).toContainEqual(
          receiptNotice("warning", CREATE_UNKNOWN),
        );
      });
      expect(
        receiptToasts().filter(
          (item) => "type" in item && item.type === "error",
        ),
      ).toHaveLength(0);
      expect(view.getByRole("alertdialog").textContent).toContain(
        CREATE_UNKNOWN,
      );

      fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
      await waitFor(() => {
        expect(receiptToasts()).toContainEqual(
          receiptNotice("success", "Queued 1 receipt."),
        );
      });
      const [first, second] = sentTokens(fetchMock);
      expect(second).toEqual(first);
    },
  );

  it("keeps a batch that may have been made through closing the dialog and leaving the page, so the next send replays it instead of making a second batch", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const rows = [makeContribution()];
    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    view.unmount();

    const again = renderMainBody(rows);
    fireEvent.click(again.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await again.findByRole("alertdialog");
    expect(dialog.textContent).toContain(CREATE_UNKNOWN);
    fireEvent.click(again.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });

    const sent = sentTokens(fetchMock);
    expect(sent.map(({ confirmationToken }) => confirmationToken)).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(sent[1]?.records).toEqual(sent[0]?.records);
    expect(
      receiptToasts().filter((item) => "type" in item && item.type === "error"),
    ).toHaveLength(0);
  });

  it("keeps the batch on the page from the moment its first request goes out, so a fresh page waits for that request instead of making a second batch (red: a second token)", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");
    let answerCreate: (value: Response) => void = () => {};

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerCreate = resolve;
          }),
      )
      .mockResolvedValue(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const rows = [makeContribution()];
    const view = renderMainBody(rows);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.unmount();

    const again = renderMainBody(rows);
    fireEvent.click(again.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(
      await again.findByRole("button", { name: "Send receipts" }),
    );
    await act(async () => {
      answerCreate(okBatchResponse({ processed: 1, succeeded: 1 }));
    });
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });

    expect(
      sentTokens(fetchMock).map(({ confirmationToken }) => confirmationToken),
    ).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(
      receiptToasts().filter(
        (item) => "type" in item && item.type === "success",
      ),
    ).toHaveLength(1);
  });

  it("retires a dialog opened on a fresh page for a pending batch when that batch finishes before Send is pressed, so it never makes a second batch (red: the dialog stayed open with a new token to send)", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");
    let answerCreate: (value: Response) => void = () => {};

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerCreate = resolve;
          }),
      )
      .mockResolvedValue(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const rows = [makeContribution()];
    const view = renderMainBody(rows);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.unmount();

    const again = renderMainBody(rows);
    fireEvent.click(again.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    await again.findByRole("button", { name: "Send receipts" });
    await act(async () => {
      answerCreate(okBatchResponse({ processed: 1, succeeded: 1 }));
    });
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });

    await waitFor(() => expect(again.queryByRole("alertdialog")).toBeNull());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      sentTokens(fetchMock).map(({ confirmationToken }) => confirmationToken),
    ).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("ignores a Send pressed after the batch finishes but before the retired dialog leaves the screen, so it never makes a second batch (red: the press made a new token)", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");
    let answerCreate: (value: Response) => void = () => {};

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerCreate = resolve;
          }),
      )
      .mockResolvedValue(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const rows = [makeContribution()];
    const view = renderMainBody(rows);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.unmount();

    const again = renderMainBody(rows);
    fireEvent.click(again.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const send = await again.findByRole("button", { name: "Send receipts" });
    await act(async () => {
      answerCreate(okBatchResponse({ processed: 1, succeeded: 1 }));
      await vi.waitFor(() =>
        expect(receiptToasts()).toContainEqual(
          receiptNotice("success", "Queued 1 receipt."),
        ),
      );
      expect(send.isConnected).toBe(true);
      send.click();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    await waitFor(() => expect(again.queryByRole("alertdialog")).toBeNull());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      sentTokens(fetchMock).map(({ confirmationToken }) => confirmationToken),
    ).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("keeps a batch that may be saved through closing the dialog after a retry of it is refused, so the next send continues that batch (red: a second batch)", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(okBatchResponse({ status: "running" }))
      .mockResolvedValueOnce(
        Response.json(
          { error: "The batch is busy. Try again." },
          { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
        ),
      )
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const gift = makeContribution();
    const view = renderMainBody([gift]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("error", "The batch is busy. Try again."),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });
    expect(randomUUID).toHaveBeenCalledOnce();
    const requests = sentTokens(fetchMock);
    expect(requests[0]?.records).toEqual([
      {
        id: gift.id,
        receiptStatus: gift.receiptStatus,
        stagedGiftId: gift.stagedGiftId,
      },
    ]);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual(requests[0]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(requests.map(({ confirmationToken }) => confirmationToken)).toEqual([
      "confirmation-token",
      "confirmation-token",
      "confirmation-token",
    ]);
  });

  it("names the earlier batch's gifts and offers to resume it when a different selection is opened while that batch is held, sends only that batch, and keeps the new selection (red: the earlier gifts were shown as if they were the new selection)", async () => {
    randomUUID
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValueOnce(okBatchResponse({ processed: 1, succeeded: 1 }));

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);
    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", CREATE_UNKNOWN),
      );
    });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    view.unmount();

    const later = renderMainBody([
      makeContribution({
        id: "00000000-0000-4000-8000-000000000002",
        donorName: "Grace Hopper",
        stagedGiftId: "00000000-0000-4000-8000-000000000102",
      }),
      makeContribution({
        id: "00000000-0000-4000-8000-000000000003",
        donorName: "Katherine Johnson",
        stagedGiftId: "00000000-0000-4000-8000-000000000103",
      }),
    ]);

    fireEvent.click(later.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await later.findByRole("alertdialog");
    expect(
      within(dialog).getByText("Resume the earlier receipt batch?"),
    ).toBeTruthy();
    expect(dialog.textContent).toContain(
      "An earlier receipt batch for 1 gift may not have finished. Resume it first. The 2 gifts selected now aren’t part of it and won’t be sent.",
    );

    const gifts = within(dialog).getByRole("list", {
      name: "Gifts in the earlier batch",
    });

    expect(
      within(gifts)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Ada Lovelace · $100.00"]);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Resume earlier batch" }),
    );
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 1 receipt."),
      );
    });
    const sent = sentTokens(fetchMock);
    expect(sent.map(({ confirmationToken }) => confirmationToken)).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(sent[1]?.records).toEqual(sent[0]?.records);
    await waitFor(() => expect(later.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(later.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    expect((await later.findByRole("alertdialog")).textContent).toContain(
      "Sends a receipt for each ready gift among 2 selected contributions.",
    );
  });

  describe("an earlier batch held while other gifts are selected", () => {
    const gift = (
      n: number,
      donorName: string,
      overrides: Partial<Contribution> = {},
    ) =>
      makeContribution({
        id: `00000000-0000-4000-8000-00000000000${n}`,
        donorName,
        stagedGiftId: `00000000-0000-4000-8000-00000000010${n}`,
        ...overrides,
      });

    function lostThenSent(count: number) {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error("Connection lost."))
        .mockResolvedValueOnce(
          okBatchResponse({ processed: count, succeeded: count }),
        );

      vi.stubGlobal("fetch", fetchMock);

      return fetchMock;
    }

    async function holdBatchFor(rows: Contribution[]) {
      const view = renderMainBody(rows);
      fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
      fireEvent.click(
        await view.findByRole("button", { name: "Send receipts" }),
      );
      await waitFor(() => {
        expect(receiptToasts()).toContainEqual(
          receiptNotice("warning", CREATE_UNKNOWN),
        );
      });
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      view.unmount();
    }

    async function reopenBatchWithHiddenGift() {
      const a = gift(1, "Ada Lovelace");
      const b = gift(2, "Grace Hopper");
      const c = gift(3, "Katherine Johnson");
      const fetchMock = lostThenSent(1);

      const view = render(
        <ContributionsMainBody
          data={[a, b, c]}
          isLoading={false}
          onSelectContribution={vi.fn<() => void>()}
        />,
      );

      const checkbox = (donor: string) =>
        view.getByRole("checkbox", { name: new RegExp(donor) });

      fireEvent.click(checkbox(a.donorName));
      fireEvent.click(checkbox(b.donorName));

      const search = view.getByRole("searchbox", {
        name: "Search contributions",
      });

      fireEvent.change(search, { target: { value: a.id } });
      await waitFor(() =>
        expect(view.queryAllByText(b.donorName)).toHaveLength(0),
      );
      fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
      fireEvent.click(
        await view.findByRole("button", { name: "Send receipts" }),
      );
      await waitFor(() =>
        expect(receiptToasts()).toContainEqual(
          receiptNotice("warning", CREATE_UNKNOWN),
        ),
      );
      expect(sentTokens(fetchMock)[0]?.records).toEqual([
        expect.objectContaining({ id: a.id, stagedGiftId: a.stagedGiftId }),
      ]);
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      fireEvent.change(search, { target: { value: "" } });
      await waitFor(() =>
        expect(checkbox(b.donorName).getAttribute("aria-checked")).toBe("true"),
      );
      fireEvent.click(checkbox(c.donorName));
      fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
      const dialog = await view.findByRole("alertdialog");

      return { a, b, c, checkbox, dialog, fetchMock, view };
    }

    it("counts both the originally hidden gift and the newly selected gift outside the submitted batch", async () => {
      const { dialog } = await reopenBatchWithHiddenGift();
      expect(dialog.textContent).toContain(
        "Of the 3 gifts selected now, 2 aren’t part of it and won’t be sent.",
      );
    });

    it("keeps the originally hidden gift and the newly selected gift checked after resuming the submitted batch", async () => {
      const { a, b, c, checkbox, dialog, fetchMock, view } =
        await reopenBatchWithHiddenGift();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Resume earlier batch" }),
      );
      await waitFor(() =>
        expect(receiptToasts()).toContainEqual(
          receiptNotice("success", "Queued 1 receipt."),
        ),
      );
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      const submissions = sentTokens(fetchMock);
      expect(submissions).toHaveLength(2);
      expect(submissions[1]).toEqual(submissions[0]);
      expect(checkbox(a.donorName).getAttribute("aria-checked")).toBe("false");
      expect(checkbox(b.donorName).getAttribute("aria-checked")).toBe("true");
      expect(checkbox(c.donorName).getAttribute("aria-checked")).toBe("true");
    });

    it("tells staff only what happens to the selected gifts the earlier batch does not hold, and keeps only those selected after it is resumed (red: a gift in the earlier batch was said not to be sent)", async () => {
      lostThenSent(2);
      await holdBatchFor([gift(1, "Ada Lovelace"), gift(2, "Grace Hopper")]);

      const later = renderMainBody([
        gift(2, "Grace Hopper"),
        gift(3, "Katherine Johnson"),
      ]);

      fireEvent.click(
        later.getByRole("button", { name: BULK_RECEIPTS_ACTION }),
      );
      const dialog = await later.findByRole("alertdialog");
      expect(dialog.textContent).toContain(
        "An earlier receipt batch for 2 gifts may not have finished. Resume it first. Of the 2 gifts selected now, 1 isn’t part of it and won’t be sent.",
      );

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Resume earlier batch" }),
      );
      await waitFor(() => {
        expect(receiptToasts()).toContainEqual(
          receiptNotice("success", "Queued 2 receipts."),
        );
      });
      await waitFor(() => expect(later.queryByRole("alertdialog")).toBeNull());
      fireEvent.click(
        later.getByRole("button", { name: BULK_RECEIPTS_ACTION }),
      );
      expect((await later.findByRole("alertdialog")).textContent).toContain(
        "Sends a receipt for each ready gift among 1 selected contribution.",
      );
    });

    it("lists and counts only the gifts the earlier batch sends, not those it skips (red: skipped gifts filled the list and hid the one being sent)", async () => {
      lostThenSent(1);
      await holdBatchFor([
        ...[2, 3, 4, 5, 6].map((n) =>
          gift(n, `Pending donor ${n}`, { status: "pending" }),
        ),
        gift(7, "Grace Hopper"),
      ]);

      const later = renderMainBody([gift(8, "Katherine Johnson")]);
      fireEvent.click(
        later.getByRole("button", { name: BULK_RECEIPTS_ACTION }),
      );
      const dialog = await later.findByRole("alertdialog");
      expect(dialog.textContent).toContain(
        "An earlier receipt batch for 1 gift may not have finished.",
      );

      const gifts = within(dialog).getByRole("list", {
        name: "Gifts in the earlier batch",
      });

      expect(
        within(gifts)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(["Grace Hopper · $100.00"]);
    });

    it("keeps a gift selected behind a filter when the earlier batch is resumed, and says it is not part of that batch (red: the filtered selection read as the earlier batch, and resuming it cleared the hidden gift)", async () => {
      lostThenSent(1);
      await holdBatchFor([gift(1, "Ada Lovelace")]);

      const later = renderMainBody([
        gift(1, "Ada Lovelace"),
        gift(2, "Grace Hopper"),
      ]);

      const search = later.getByRole("searchbox", {
        name: "Search contributions",
      });

      fireEvent.change(search, { target: { value: gift(1, "").id } });
      await waitFor(() =>
        expect(later.queryAllByText("Grace Hopper")).toHaveLength(0),
      );
      fireEvent.click(
        later.getByRole("button", { name: BULK_RECEIPTS_ACTION }),
      );
      const dialog = await later.findByRole("alertdialog");
      expect(dialog.textContent).toContain(
        "Of the 2 gifts selected now, 1 isn’t part of it and won’t be sent.",
      );

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Resume earlier batch" }),
      );
      await waitFor(() => {
        expect(receiptToasts()).toContainEqual(
          receiptNotice("success", "Queued 1 receipt."),
        );
      });
      await waitFor(() => expect(later.queryByRole("alertdialog")).toBeNull());
      fireEvent.change(search, { target: { value: "" } });
      await waitFor(() =>
        expect(later.queryAllByText("Grace Hopper").length).toBeGreaterThan(0),
      );
      fireEvent.click(
        later.getByRole("button", { name: BULK_RECEIPTS_ACTION }),
      );
      expect((await later.findByRole("alertdialog")).textContent).toContain(
        "Sends a receipt for each ready gift among 1 selected contribution.",
      );
    });
  });

  it("refuses more than 1,000 receipts before anything is sent or held, and keeps exactly 1,000 sendable (red: 1,001 were offered for sending)", async () => {
    const fetchMock = stubBatchFetch();

    const gifts = (count: number) =>
      Array.from({ length: count }, (_, index) => {
        const suffix = String(index + 1).padStart(12, "0");

        return makeContribution({
          id: `00000000-0000-4000-8000-${suffix}`,
          stagedGiftId: `00000000-0000-4000-9000-${suffix}`,
        });
      });

    const over = renderMainBody(gifts(1001));
    fireEvent.click(over.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const dialog = await over.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "A batch can send up to 1,000 receipts. Select fewer gifts and send the rest in another batch.",
    );
    const send = within(dialog).getByRole("button", { name: "Send receipts" });
    expect(
      (send instanceof HTMLButtonElement && send.disabled) ||
        send.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    fireEvent.click(send);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(over.queryByRole("alertdialog")).toBeNull());
    over.unmount();

    const exact = renderMainBody(gifts(1000));
    fireEvent.click(exact.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    const exactDialog = await exact.findByRole("alertdialog");
    expect(exactDialog.textContent).not.toContain("up to 1,000 receipts");
    fireEvent.click(
      within(exactDialog).getByRole("button", { name: "Send receipts" }),
    );
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", expect.stringMatching(/^Queued /)),
      );
    });
    expect(sentTokens(fetchMock).map(({ records }) => records.length)).toEqual([
      1000,
    ]);
  });

  it("shows Queuing receipts... without a count while the one request is pending", async () => {
    let resolveBatch: (value: Response) => void = () => {};

    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBatch = resolve;
        }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const rows = Array.from({ length: 30 }, (_, index) =>
      makeContribution({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      }),
    );

    const view = renderMainBody(rows);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await expect(
      view.findByRole("button", {
        name: "Queuing receipts...",
      }),
    ).resolves.toBeTruthy();

    await act(async () => {
      resolveBatch(okBatchResponse({ processed: 30, succeeded: 30 }));
    });
    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("success", "Queued 30 receipts."),
      );
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("shows a failure message when processing reaches a failed terminal state", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      okBatchResponse({
        status: "failed",
        processed: 1,
        failed: 1,
        followUpTasksCreated: 1,
      }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("error", "The receipt batch failed: 0 queued, 1 failed."),
      );
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("warns when processing completes with failed or skipped items", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      okBatchResponse({
        status: "complete_with_issues",
        processed: 3,
        succeeded: 1,
        failed: 1,
        skipped: 1,
        followUpTasksCreated: 1,
      }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const view = renderMainBody([makeContribution()]);

    fireEvent.click(view.getByRole("button", { name: BULK_RECEIPTS_ACTION }));
    fireEvent.click(await view.findByRole("button", { name: "Send receipts" }));

    await waitFor(() => {
      expect(receiptToasts()).toContainEqual(
        receiptNotice("warning", "Queued 1 receipt; 1 failed and 1 skipped."),
      );
    });
    expect(
      receiptToasts().filter(
        (item) => "type" in item && item.type === "success",
      ),
    ).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("ContributionsMainBody skip to gifts", () => {
  it("offers a skip link first, ahead of Needs attention and the summary", () => {
    const view = render(
      <ContributionsMainBody
        data={[makeContribution()]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    const link = view.getByRole("link", { name: "Skip to gifts" });

    const firstFocusable = view.container.querySelector<HTMLElement>(
      "a[href], button, input, [tabindex]:not([tabindex='-1'])",
    );

    expect(firstFocusable).toBe(link);
    // Invisible until focused, so it costs sighted mouse users nothing; it
    // keeps its padding when shown (sr-only would reset it on focus).
    const classes = link.className.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining([
        "opacity-0",
        "focus:opacity-100",
        "pointer-events-none",
        "focus:pointer-events-auto",
        "focus:ring-2",
        "focus:ring-ring",
        "px-3",
        "py-2",
      ]),
    );
    expect(classes).not.toContain("focus:not-sr-only");
  });

  it("moves focus to the first gift in the grid", () => {
    const view = render(
      <ContributionsMainBody
        data={[makeContribution()]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(view.getByRole("link", { name: "Skip to gifts" }));

    const firstGift = view.container.querySelector<HTMLElement>(
      "[data-grid-row-primary]",
    );

    expect(firstGift).toBeTruthy();
    expect(document.activeElement).toBe(firstGift);
  });

  it("lands on the gifts search when no gift is listed", () => {
    const view = render(
      <ContributionsMainBody
        data={[]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(view.getByRole("link", { name: "Skip to gifts" }));

    // With no gifts the grid is an empty state; focus lands inside it
    // rather than staying on the link.
    const gifts = view.container.querySelector("#contribution-gifts");
    expect(gifts?.contains(document.activeElement)).toBe(true);
  });
});

describe("ContributionsMainBody jump to gifts on phones", () => {
  it("shows touch users a visible Jump to gifts link that reaches the first gift", () => {
    const view = render(
      <ContributionsMainBody
        data={[makeContribution()]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    // Needs attention and the summary push the first gift below the fold on
    // phones and small tablets (640 included), where gifts show as cards;
    // the keyboard-only skip link does not help a touch user.
    const link = view.getByRole("link", { name: "Jump to gifts" });
    expect(link.getAttribute("href")).toBe("#contribution-gifts");
    const classes = link.className.split(" ");
    expect(classes).toContain("md:hidden");
    expect(classes).not.toContain("sm:hidden");
    expect(classes).not.toContain("opacity-0");
    // Where it shows it replaces the invisible skip link, so a keyboard user
    // there does not meet two links to the same place.
    const skip = view.getByRole("link", { name: "Skip to gifts" });
    expect(skip.className.split(" ")).toContain("max-md:hidden");

    fireEvent.click(link);
    expect(document.activeElement).toBe(
      view.container.querySelector("[data-grid-row-primary]"),
    );
  });

  it("is left out when there are no gifts to jump to", () => {
    const view = render(
      <ContributionsMainBody
        data={[]}
        isLoading={false}
        onSelectContribution={vi.fn<() => void>()}
      />,
    );

    expect(view.queryByRole("link", { name: "Jump to gifts" })).toBeNull();
  });
});

describe("contributions surface design tokens", () => {
  it("uses semantic tokens and explicit transitions (no raw palette, no transition-all)", () => {
    const paths = [
      "apps/admin/app/(app)/contributions/main-body.tsx",
      "apps/admin/app/(app)/contributions/page-client.tsx",
    ];

    for (const path of paths) {
      const source = readRepoFile(path);

      expect(source, `${path} must not use transition-all`).not.toContain(
        "transition-all",
      );
      // Raw light-biased palette classes (bg-white, text-zinc-900, rose
      // accents) render wrong in dark mode; use semantic tokens instead
      // (bg-card, text-foreground, text-muted-foreground, destructive).
      expect(
        source,
        `${path} must use semantic color tokens, not raw white/zinc/rose utilities`,
      ).not.toMatch(/-(?:white|zinc-\d+|rose-\d+)\b/);
    }
  });
});

describe("ContributionsMainBody row openers", () => {
  it("keeps the gift row's button when its opener and needs-attention list change", () => {
    const contribution = makeContribution();
    const first = vi.fn<(row: Contribution) => void>();
    const latest = vi.fn<(row: Contribution) => void>();

    const view = render(
      <ContributionsMainBody
        data={[contribution]}
        isLoading={false}
        needsAttentionGroups={[]}
        onSelectContribution={first}
      />,
    );

    const opener = view.container.querySelector<HTMLElement>(
      "[data-grid-row-primary]",
    );

    assert.isNotNull(opener);
    opener.focus();

    view.rerender(
      <ContributionsMainBody
        data={[contribution]}
        isLoading={false}
        needsAttentionGroups={[]}
        onSelectContribution={latest}
      />,
    );

    expect(
      view.container.querySelector<HTMLElement>("[data-grid-row-primary]"),
    ).toBe(opener);
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    expect(latest).toHaveBeenCalledWith(contribution);
    expect(first).not.toHaveBeenCalled();
  });
});
