// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  parseAdminContributionsListResponse,
  useAdminContributionsInfiniteGrid,
} from "../../../../packages/database/hooks/admin-contributions-infinite";
import type { ContributionGridRow } from "../../../../packages/database/hooks/admin-contributions-infinite";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

function makeContributionRow(
  overrides: Partial<ContributionGridRow> & Pick<ContributionGridRow, "id">,
): ContributionGridRow {
  const amount = overrides.amount ?? 100;

  return {
    donorId: "donor-1",
    donorName: "Ada",
    donorEmail: "ada@example.org",
    donorAvatar: null,
    donorType: "individual",
    donorPhone: null,
    donorLocation: null,
    organizationName: null,
    amount,
    amountGross: overrides.amountGross ?? amount,
    amountNet: amount,
    amountFee: 0,
    amountTaxDeductible: amount,
    currency: "USD",
    date: "2026-12-01",
    contributionDate: "2026-12-01",
    createdAt: "2026-12-01T12:00:00.000Z",
    updatedAt: "2026-12-01T12:00:00.000Z",
    settlementDate: null,
    depositDate: null,
    status: "completed",
    subStatus: null,
    type: "One-time",
    paymentMethod: "Credit Card",
    source: "Online",
    fundId: "fund-1",
    fundCode: "GEN",
    fundName: "General Fund",
    missionaryId: null,
    missionaryName: null,
    campaignId: null,
    receiptStatus: "sent",
    receiptSent: true,
    receiptSentAt: "2026-12-01T12:05:00.000Z",
    annualStatementEligible: true,
    entryMethod: "api",
    reconciliationStatus: "reconciled",
    transactionId: "tx-1",
    externalTransactionId: null,
    processorTransactionId: null,
    notes: null,
    notesPreview: null,
    isAnonymous: false,
    ...overrides,
  };
}

const CONTRIBUTIONS: ContributionGridRow[] = [
  makeContributionRow({
    id: "gift-1",
    donorName: "Ada",
    status: "completed",
    amount: 40,
  }),
  makeContributionRow({
    id: "gift-2",
    donorName: "Ben",
    status: "pending",
    amount: 10,
  }),
  makeContributionRow({
    id: "gift-3",
    donorName: "Cy",
    status: "failed",
    amount: 30,
  }),
  makeContributionRow({
    id: "gift-4",
    donorName: "Di",
    status: "pending",
    amount: 20,
  }),
];

function contributionsFetch() {
  return vi.fn(async (input: string | URL) => {
    const url = new URL(String(input), "http://localhost");

    if (url.pathname === "/api/admin/contributions/summary") {
      return {
        ok: true,
        json: async () => ({
          totalReceived: 0,
          successfulCount: 0,
          pendingAmount: 0,
          pendingCount: 0,
          averageGift: 0,
          recurringCount: 0,
        }),
      };
    }

    const statuses = url.searchParams.getAll("status");

    const filtered = statuses.length
      ? CONTRIBUTIONS.filter((row) => statuses.includes(row.status))
      : CONTRIBUTIONS;

    const rows =
      url.searchParams.get("sort") === "amount"
        ? [...filtered].sort((a, b) => a.amount - b.amount)
        : filtered;

    return {
      ok: true,
      json: async () => ({ rows, hasMore: false, nextCursor: null }),
    };
  });
}

type BoundaryState = { error: Error | null };

class CaptureErrors extends React.Component<
  { children: React.ReactNode; errors: Error[] },
  BoundaryState
> {
  constructor(props: { children: React.ReactNode; errors: Error[] }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.errors.push(error);
  }

  render() {
    return this.state.error ? null : this.props.children;
  }
}

function wrapperCapturing(errors: Error[]) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryProvider>
        <CaptureErrors errors={errors}>{children}</CaptureErrors>
      </QueryProvider>
    );
  };
}

function renderGrid(errors: Error[]) {
  return renderHook(() => useAdminContributionsInfiniteGrid(), {
    wrapper: wrapperCapturing(errors),
    // StrictMode must be the root: React replays effects only beneath it.
    reactStrictMode: true,
  });
}

async function expectRows(
  read: () => { id: string }[],
  errors: Error[],
  ids: string[],
) {
  await waitFor(() => {
    expect(errors.map((error) => error.message)).toEqual([]);
    expect(read().map((row) => row.id)).toEqual(ids);
  });
}

function captureConsoleErrors() {
  return vi.spyOn(console, "error").mockImplementation(() => {});
}

let consoleError: ReturnType<typeof captureConsoleErrors>;

beforeEach(() => {
  getQueryClient().clear();
  // React logs every error a boundary catches; the assertions read `errors`.
  consoleError = captureConsoleErrors();
});

afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

const ALL_IDS = ["gift-1", "gift-2", "gift-3", "gift-4"];
const COMPLETED = [{ id: "status", value: ["completed"] }];
const PENDING = [{ id: "status", value: ["pending"] }];

describe("useAdminContributionsInfiniteGrid", () => {
  it("retries a suspended sort without replacing a registered collection ID", async () => {
    vi.stubGlobal("fetch", contributionsFetch());

    const errors: Error[] = [];
    let resume: () => void;

    const pause = new Promise<void>((resolve) => {
      resume = resolve;
    });

    const attempted = vi.fn<(id: string) => void>();

    const { result } = renderHook(
      () => {
        const grid = useAdminContributionsInfiniteGrid();

        if (grid.sorting[0]?.id === "amountGross") {
          attempted(grid.sorting[0].id);
          React.use(pause);
        }

        return grid;
      },
      { wrapper: wrapperCapturing(errors) },
    );

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    await act(async () => {
      React.startTransition(() => {
        result.current.onSortingChange([{ id: "amountGross", desc: false }]);
      });
    });
    expect(attempted).toHaveBeenCalledWith("amountGross");
    expect(result.current.sorting[0]?.id).not.toBe("amountGross");
    await act(async () => {
      resume();
      await pause;
    });

    await expectRows(() => result.current.rows, errors, [
      "gift-2",
      "gift-4",
      "gift-3",
      "gift-1",
    ]);
    expect(result.current.sorting[0]?.id).toBe("amountGross");
  });

  it("preserves the raw ordered filters in the query key across equivalent updates", async () => {
    vi.stubGlobal("fetch", contributionsFetch());

    const errors: Error[] = [];

    const { result } = renderGrid(errors);

    await expectRows(() => result.current.rows, errors, ALL_IDS);

    const filters = [{ value: { z: 1, a: 2 }, id: "extra", label: "raw" }];

    act(() => result.current.onFiltersChange(filters));

    const entries = () =>
      getQueryClient()
        .getQueryCache()
        .findAll({ queryKey: ["admin", "contributions", "infinite"] });

    await waitFor(() => expect(entries()).toHaveLength(2));

    const raw = entries().at(-1)?.queryKey;

    expect(JSON.stringify(raw)).toBe(
      '["admin","contributions","infinite",{"filters":[{"value":{"z":1,"a":2},"id":"extra","label":"raw"}],"sorting":[{"id":"date","desc":true}]}]',
    );

    const permuted = [{ id: "extra", label: "raw", value: { a: 2, z: 1 } }];

    vi.useFakeTimers();

    try {
      act(() => result.current.onFiltersChange(permuted));
      act(() => {
        vi.advanceTimersByTime(250);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(entries()).toHaveLength(2);
    expect(entries().at(-1)?.queryKey).toBe(raw);
    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(result.current.isError).toBe(false);
  });

  it("returns to every contribution when a column filter is cleared", async () => {
    vi.stubGlobal("fetch", contributionsFetch());
    const errors: Error[] = [];
    const { result } = renderGrid(errors);
    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);
    act(() => result.current.onFiltersChange(COMPLETED));
    await expectRows(rows, errors, ["gift-1"]);
    act(() => result.current.onFiltersChange([]));
    await expectRows(rows, errors, ALL_IDS);
    expect(result.current.isError).toBe(false);
  });

  it("goes back to a filter it already showed", async () => {
    vi.stubGlobal("fetch", contributionsFetch());
    const errors: Error[] = [];
    const { result } = renderGrid(errors);
    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);
    act(() => result.current.onFiltersChange(PENDING));
    await expectRows(rows, errors, ["gift-2", "gift-4"]);
    act(() => result.current.onFiltersChange(COMPLETED));
    await expectRows(rows, errors, ["gift-1"]);
    act(() => result.current.onFiltersChange(PENDING));
    await expectRows(rows, errors, ["gift-2", "gift-4"]);
    expect(result.current.isError).toBe(false);
  });

  it("goes back to the default sort after sorting by amount", async () => {
    vi.stubGlobal("fetch", contributionsFetch());
    const errors: Error[] = [];
    const { result } = renderGrid(errors);
    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);
    act(() =>
      result.current.onSortingChange([{ id: "amountGross", desc: false }]),
    );
    await expectRows(rows, errors, ["gift-2", "gift-4", "gift-3", "gift-1"]);
    act(() => result.current.onSortingChange([{ id: "date", desc: true }]));
    await expectRows(rows, errors, ALL_IDS);
    expect(result.current.isError).toBe(false);
  });

  it("mounts again over cached contributions without inserting a row twice", async () => {
    vi.stubGlobal("fetch", contributionsFetch());
    const errors: Error[] = [];
    const first = renderGrid(errors);
    await expectRows(() => first.result.current.rows, errors, ALL_IDS);
    first.unmount();
    await act(async () => {
      await getQueryClient().invalidateQueries();
    });

    const { result } = renderGrid(errors);
    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(result.current.isError).toBe(false);
  });

  it("retains reversed payments in the same page as processing payments", () => {
    const rows = [
      { ...makeContributionRow({ id: "voided" }), status: "reversed" },
      { ...makeContributionRow({ id: "ach" }), status: "processing" },
    ];

    const page = { rows, hasMore: false, nextCursor: null };

    expect(parseAdminContributionsListResponse(page)).toStrictEqual(page);
  });

  it("parses and exposes delayed ACH processing contributions and rejects unknown statuses", async () => {
    const achRow = makeContributionRow({
      id: "gift-ach-1",
      donorName: "Grace Hopper",
      status: "processing",
      paymentMethod: "Bank Transfer",
      amount: 15_000,
      createdAt: null,
      updatedAt: null,
      settlementDate: null,
      depositDate: null,
      receiptStatus: "not_sent",
      receiptSent: false,
      receiptSentAt: null,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");

        if (url.pathname === "/api/admin/contributions/summary") {
          return {
            ok: true,
            json: async () => ({
              totalReceived: 0,
              successfulCount: 0,
              pendingAmount: 15_000,
              pendingCount: 1,
              averageGift: 0,
              recurringCount: 0,
            }),
          };
        }

        return {
          ok: true,
          json: async () => ({
            rows: [achRow],
            hasMore: false,
            nextCursor: null,
          }),
        };
      }),
    );

    const errors: Error[] = [];
    const { result } = renderGrid(errors);
    await expectRows(() => result.current.rows, errors, ["gift-ach-1"]);
    const loaded = result.current.rows[0];
    assert.isDefined(loaded);
    expect(loaded.status).toBe("processing");

    const statusLabels = {
      completed: "Completed",
      pending: "Pending",
      processing: "Processing",
      failed: "Failed",
      refunded: "Refunded",
      reversed: "Reversed",
    } satisfies Record<typeof loaded.status, string>;

    expect(statusLabels[loaded.status]).toBe("Processing");

    const knownStatus = makeContributionRow({
      id: "gift-bad",
      donorName: "Bad",
    });

    const unknownStatus = { ...knownStatus, status: "unknown_state" };

    const page = (row: typeof unknownStatus) => ({
      rows: [row],
      hasMore: false,
      nextCursor: null,
    });

    expect(parseAdminContributionsListResponse(page(knownStatus)).rows).toEqual(
      [knownStatus],
    );
    expect(() =>
      parseAdminContributionsListResponse(page(unknownStatus)),
    ).toThrow(/status/);

    getQueryClient().clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");

        if (url.pathname === "/api/admin/contributions/summary") {
          return {
            ok: true,
            json: async () => ({
              totalReceived: 0,
              successfulCount: 0,
              pendingAmount: 0,
              pendingCount: 0,
              averageGift: 0,
              recurringCount: 0,
            }),
          };
        }

        return {
          ok: true,
          json: async () => page(unknownStatus),
        };
      }),
    );

    const invalid = renderGrid(errors);
    await waitFor(() => {
      expect(invalid.result.current.isError).toBe(true);
    });
  });

  it("validates the complete ContributionGridRow schema including nullable timestamps and rejects partial rows", () => {
    const validRow = makeContributionRow({
      id: "gift-nullable-ts",
      status: "processing",
      createdAt: null,
      updatedAt: null,
      settlementDate: null,
      depositDate: null,
      receiptSentAt: null,
    });

    const parsed = parseAdminContributionsListResponse({
      rows: [{ ...validRow, extraServerField: "ignored" }],
      nextCursor: null,
      hasMore: false,
    });

    expect(parsed.rows).toEqual([validRow]);

    expect(() =>
      parseAdminContributionsListResponse({
        rows: [{ id: "gift-partial", status: "completed" }],
        nextCursor: null,
        hasMore: false,
      }),
    ).toThrow(/donorId/);
  });
});
