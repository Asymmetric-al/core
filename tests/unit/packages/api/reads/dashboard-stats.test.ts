import "next/dist/server/node-environment-baseline";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { AuthClient } from "@supabase/supabase-js";
import { getAdminClient } from "@asym/database/supabase/admin";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";
import { readFileSync } from "node:fs";
import { cacheLife, cacheTag } from "next/cache";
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
import { getDashboardStats } from "../../../../../packages/api/src/reads/dashboard-stats";
import type { DashboardStatsClient } from "../../../../../packages/api/src/reads/dashboard-stats";
import type { Json } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-dashboard-admin");
});

type QueryResult<T> = {
  data: T;
  count?: number | null;
  error: { message: string } | null;
};

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

function pageResult<T>(result: QueryResult<T>) {
  return {
    result,
    select: vi.fn<(columns: string) => void>(),
    eq: vi.fn<(field: string, value: string) => void>(),
    is: vi.fn<(field: string, value: null) => void>(),
    in: vi.fn<(field: string, values: string[]) => void>(),
    or: vi.fn<(clause: string) => void>(),
    order: vi.fn<(field: string, options: { ascending: boolean }) => void>(),
    range: vi.fn<(start: number, end: number) => void>(),
  };
}

type Page = ReturnType<typeof pageResult>;

function recordFilters(page: Page, params: URLSearchParams) {
  for (const [field, term] of params) {
    if (field === "select") {
      page.select(term);
    } else if (field === "order") {
      for (const sort of term.split(",")) {
        const [key, direction] = sort.split(".");

        if (!key || (direction !== "asc" && direction !== "desc")) {
          throw new Error("Invalid dashboard order");
        }

        page.order(key, { ascending: direction === "asc" });
      }
    } else if (field === "or") {
      page.or(term.slice(1, -1));
    } else if (field === "offset") {
      const start = Number(term);
      page.range(start, start + Number(params.get("limit")) - 1);
    } else if (term.startsWith("eq.")) {
      page.eq(field, term.slice(3));
    } else if (term === "is.null") {
      page.is(field, null);
    } else if (term.startsWith("in.(")) {
      page.in(field, term.slice(4, -1).split(","));
    } else if (
      field !== "limit" &&
      !(field === "intake_format" && term === "neq.line_based")
    ) {
      throw new Error(`Unexpected dashboard filter ${field}`);
    }
  }
}

const NOT_READY = [
  {
    ready: false,
    month_start: null,
    currency: null,
    designated_cents: null,
    fee_cover_cents: null,
    designated_gift_count: null,
  },
];

type KeptMonth = {
  month_start: string;
  currency: string;
  designated_cents: number;
  designated_gift_count: number;
};

function keptMonths(rows: KeptMonth[]) {
  return rows.map((row) => ({ ready: true, fee_cover_cents: 0, ...row }));
}

function postedLines(lineCount: number, giftDate = "2026-11-03") {
  return Array.from({ length: lineCount }, (_, index) => ({
    tenant_id: "tenant-1",
    posted_gift_id: `posted-${Math.floor(index / 2)}`,
    fund_id: "fund-1",
    missionary_id: null,
    legal_entity_id: "entity-1",
    donor_id: null,
    gift_date: giftDate,
    currency: "usd",
    effective_amount_cents: 50,
    recorded_outside_asym: false,
  }));
}

const lineDatesSchema = z.strictObject({
  p_date_from: z.iso.date().optional(),
  p_date_to: z.iso.date().optional(),
});

function dashboardClient(
  queries: Page[],
  adjustments: Page[],
  {
    months = NOT_READY,
    monthsLater = months,
    monthsError,
    lines = [],
    linesError,
  }: {
    months?: unknown;
    monthsLater?: unknown;
    monthsError?: { message: string };
    linesError?: { message: string };
    lines?: ReturnType<typeof postedLines>;
  } = {},
) {
  const [donors, missionaries, donations, funds, ...later] = queries;

  const pages = new Map([
    ["donors", [donors]],
    ["missionaries", [missionaries]],
    ["funds", [funds]],
    ["donations", [donations, ...later]],
    ["contribution_adjustments", adjustments],
  ]);

  let requests = 0;
  const lineReads: z.infer<typeof lineDatesSchema>[] = [];

  const client = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      requests += 1;

      const { pathname, searchParams } = postgrestRequestUrl(input);

      if (
        pathname === "/rest/v1/rpc/staff_home_counts" &&
        init?.method === "POST"
      ) {
        const body = await parsePostgrestJsonBody(init, jsonObjectSchema);

        if (body.p_tenant_id !== "tenant-1") {
          throw new Error("Unexpected home counts organization");
        }

        const failed = [donors, missionaries, funds].find(
          (page) => page?.result.error,
        );

        if (failed?.result.error) {
          return Response.json(failed.result.error, { status: 400 });
        }

        return Response.json([
          {
            crm_record_count: donors?.result.count ?? 0,
            missionary_count: missionaries?.result.count ?? 0,
            active_fund_count: funds?.result.count ?? 0,
          },
        ]);
      }

      if (
        pathname === "/rest/v1/rpc/staff_giving_months" &&
        init?.method === "POST"
      ) {
        await parsePostgrestJsonBody(init, jsonObjectSchema);

        return monthsError
          ? Response.json(monthsError, { status: 400 })
          : Response.json(lineReads.length === 0 ? months : monthsLater);
      }

      if (
        pathname === "/rest/v1/rpc/posted_gift_effective_lines_for_staff" &&
        init?.method === "POST"
      ) {
        const dates = await parsePostgrestJsonBody(init, lineDatesSchema);

        lineReads.push(dates);

        if (linesError) {
          return Response.json(linesError, { status: 400 });
        }

        const inDates = lines.filter(
          ({ gift_date }) =>
            (dates.p_date_from ?? gift_date) <= gift_date &&
            gift_date <= (dates.p_date_to ?? gift_date),
        );

        const offset = Number(searchParams.get("offset") ?? 0);
        const limit = Number(searchParams.get("limit") ?? inDates.length);

        return Response.json(inDates.slice(offset, offset + limit));
      }

      const table = pathname.slice(9);

      const page =
        pages.get(table)?.shift() ??
        (table === "contribution_adjustments"
          ? pageResult({ data: [], error: null })
          : undefined);

      if (
        !page ||
        !pathname.startsWith("/rest/v1/") ||
        searchParams.get("tenant_id") !== "eq.tenant-1"
      ) {
        throw new Error(`Unexpected dashboard read ${pathname}`);
      }

      recordFilters(page, searchParams);
      const { error, data, count: total } = page.result;

      if (init?.method !== (total === undefined ? "GET" : "HEAD")) {
        throw new Error(`Unexpected dashboard query method for ${table}`);
      }

      if (error) {
        return Response.json(error, { status: 400 });
      }

      if (total !== undefined) {
        return new Response(null, {
          headers: { "content-range": `*/${total}` },
        });
      }

      return Response.json(data);
    }),
  );

  activeClient = client;

  return {
    from: vi.spyOn(client, "from"),
    rpc: vi.spyOn(client, "rpc"),
    requests: () => requests,
    lineReads,
  };
}

const NOW = "2026-11-11T12:00:00.000Z";
const THIS_MONTH = "2026-11-05T09:00:00.000Z";
const SETTLED = ["completed", "succeeded", "success"];

type GiftRow = {
  id: string;
  amount: number | null;
  refund_amount?: number | null;
  currency?: string;
  status: string;
  gift_date: string | null;
  created_at: string;
};

function gift(
  amount: number | null,
  {
    id = "gift-1",
    refund = 0,
    at = THIS_MONTH,
    currency = "usd",
    status = "completed",
    giftDate = null,
  }: {
    id?: string;
    refund?: number | null;
    at?: string;
    currency?: string;
    status?: string;
    giftDate?: string | null;
  } = {},
): GiftRow {
  return {
    id,
    amount,
    refund_amount: refund,
    currency,
    status,
    gift_date: giftDate,
    created_at: at,
  };
}

function count(value: number) {
  return pageResult({ data: null, count: value, error: null });
}

function adjustment(
  effectiveValues: Record<string, Json>,
  {
    id = "adjustment-1",
    donationId = "gift-1",
    status = "applied",
    at = "2026-11-08T10:00:00Z",
  }: { id?: string; donationId?: string; status?: string; at?: string } = {},
) {
  return {
    id,
    donation_id: donationId,
    adjustment_type: "amount_correction",
    status,
    effective_values: effectiveValues,
    created_at: at,
  };
}

function adjustmentPage(rows: ReturnType<typeof adjustment>[] = []) {
  return pageResult({ data: rows, error: null });
}

let activeClient: DashboardStatsClient;

/** Wires the four first-wave queries; extra gift pages follow in order. */
function mockClient(
  giftPages: ReturnType<typeof pageResult>[],
  counts: { donors?: number; missionaries?: number } = {},
  adjustmentPages: ReturnType<typeof pageResult>[] = [],
) {
  const [firstPage, ...laterPages] = giftPages;
  assert.isDefined(firstPage);

  const queries = [
    count(counts.donors ?? 0),
    count(counts.missionaries ?? 0),
    firstPage,
    count(0),
    ...laterPages,
  ];

  return dashboardClient(queries, adjustmentPages).from;
}

function giftPage(rows: GiftRow[]) {
  return pageResult({ data: rows, error: null });
}

describe("api/reads/dashboard-stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      checkedFetch(async () => {
        throw new Error("Dashboard reads must use the supplied client");
      }),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  it("returns dashboard stats on the happy path", async () => {
    const donorCountQuery = count(3);
    const missionaryCountQuery = count(2);
    const revenueQuery = giftPage([gift(120), gift(80), gift(null)]);
    const activeFundsQuery = count(4);

    const queries = [
      donorCountQuery,
      missionaryCountQuery,
      revenueQuery,
      activeFundsQuery,
    ];

    const adjQuery = adjustmentPage();

    const { from, rpc } = dashboardClient(queries, [adjQuery]);

    vi.stubEnv("__NEXT_USE_CACHE", "true");
    const cacheAccess = vi.spyOn(workUnitAsyncStorage, "getStore");
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
    const result = await getDashboardStats(activeClient, "tenant-1");

    expect(result).toMatchObject({
      crmRecordCount: 3,
      totalMissionaries: 2,
      totalDonationsThisMonth: 3,
      // donations.amount is stored in cents; the total keeps that unit.
      revenueThisMonthCents: 200,
      activeFundsCount: 4,
    });
    expect(rpc).toHaveBeenCalledWith("staff_home_counts", {
      p_tenant_id: "tenant-1",
    });
    expect(revenueQuery.in).not.toHaveBeenCalledWith("status", SETTLED);
    expect(from).toHaveBeenCalledTimes(2);
    expect(adjQuery.select).toHaveBeenCalledWith(
      "id,donation_id,status,effective_values,created_at",
    );
    expect(rpc).toHaveBeenCalledWith("posted_gift_effective_lines_for_staff", {
      p_date_from: "2025-11-01",
      p_date_to: "2026-11-11",
    });
    expect(rpc).not.toHaveBeenCalledWith(
      "posted_gift_effective_lines_for_tenant",
      expect.anything(),
    );
    expect(registrations).not.toHaveBeenCalled();
    const { client } = getAdminClient();
    assert.isNotNull(client);
    expect(registrations.mock.contexts).toContain(client.auth);
    expect(cacheAccess).not.toHaveBeenCalled();
    expect(() => cacheTag("dashboard")).toThrow("cacheTag()");
    expect(cacheAccess).toHaveBeenCalledOnce();
    expect(() => cacheLife("default")).toThrow("cacheLife()");
    expect(cacheAccess).toHaveBeenCalledTimes(2);
    expect(from).toHaveBeenNthCalledWith(1, "donations");
    expect(rpc).toHaveBeenCalledWith("staff_giving_months", {
      p_from_month: "2025-11-01",
      p_to_month: "2026-11-01",
    });
  });

  it("never uses next/cache or getAdminClient in dashboard-stats.ts", () => {
    const src = readFileSync(
      new URL(
        "../../../../../packages/api/src/reads/dashboard-stats.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(src).not.toContain('"use cache"');
    expect(src).not.toContain("'use cache'");
    expect(src).not.toContain("getAdminClient");
    expect(src).not.toContain("next/cache");
    expect(src).not.toContain("loadPostedEffectiveLinesForTenant");
  });

  it.each(["pending", "processing", "failed"])(
    "includes a raw %s gift corrected to completed",
    async (status) => {
      const page = giftPage([gift(10_000, { status, refund: 1000 })]);
      mockClient([page], {}, [
        adjustmentPage([adjustment({ paymentStatus: "completed" })]),
      ]);

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(page.in).not.toHaveBeenCalledWith("status", SETTLED);
      expect(stats.revenueThisMonthCents).toBe(9000);
      expect(stats.totalDonationsThisMonth).toBe(1);
      expect(stats.givingTrend.months.at(-1)).toMatchObject({
        giftCount: 1,
        netCents: 9000,
      });
    },
  );

  it("ignores uncorrected pending gifts when determining settled totals and currency", async () => {
    mockClient([
      giftPage([
        gift(1000),
        gift(9000, { id: "pending", status: "pending", currency: "cad" }),
      ]),
    ]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.totalDonationsThisMonth).toBe(1);
    expect(stats.revenueThisMonthCents).toBe(1000);
    expect(stats.givingTrend.currency).toBe("USD");
  });

  it("uses gift date for imports and offline gifts rather than record creation", async () => {
    const page = giftPage([
      gift(1200, { id: "old-import", at: THIS_MONTH, giftDate: "2026-10-15" }),
      gift(3400, {
        id: "current-gift",
        at: "2025-01-01T00:00:00Z",
        giftDate: "2026-11-02",
      }),
      gift(5600, {
        id: "outside-window",
        at: THIS_MONTH,
        giftDate: "2025-10-31",
      }),
      gift(7800, { id: "future-gift", at: THIS_MONTH, giftDate: "2026-12-01" }),
    ]);

    mockClient([page]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(page.or).toHaveBeenCalledWith(
      "gift_date.gte.2025-11-01,and(gift_date.is.null,created_at.gte.2025-11-01T00:00:00.000Z)",
    );
    expect(stats.totalDonationsThisMonth).toBe(1);
    expect(stats.revenueThisMonthCents).toBe(3400);
    expect(stats.givingTrend.months.at(-2)).toMatchObject({
      giftCount: 1,
      netCents: 1200,
    });
    expect(stats.givingTrend.months.at(-1)).toMatchObject({
      giftCount: 1,
      netCents: 3400,
    });
  });

  it("subtracts partial refunds without adding negative refunds or negative gifts", async () => {
    mockClient([
      giftPage([
        gift(1000, { refund: 250 }),
        gift(100, { refund: 200 }),
        gift(100, { refund: -50 }),
        gift(200, { refund: null }),
      ]),
    ]);
    expect(
      (await getDashboardStats(activeClient, "tenant-1")).revenueThisMonthCents,
    ).toBe(1050);
  });

  it("applies the canonical corrected amount before subtracting refunds in both the month and trend", async () => {
    mockClient([giftPage([gift(10_000, { refund: 1000 })])], {}, [
      adjustmentPage([adjustment({ amountCents: 8000 })]),
    ]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(7000);
    expect(stats.givingTrend.months.at(-1)).toMatchObject({
      netCents: 7000,
      giftCount: 1,
      soFar: true,
    });
    expect(stats.totalDonationsThisMonth).toBe(1);
    expect(stats.givingTrend.currency).toBe("USD");
  });

  it.each([
    "failed",
    "pending",
    "refunded",
    "processing",
    "unknown",
    " FAILED ",
  ])(
    "excludes effective %s gifts from settled monthly totals and counts",
    async (paymentStatus) => {
      mockClient([giftPage([gift(10_000)])], {}, [
        adjustmentPage([
          {
            ...adjustment({ paymentStatus }),
            adjustment_type: "payment_state_correction",
          },
        ]),
      ]);

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(stats.revenueThisMonthCents).toBe(0);
      expect(stats.givingTrend.months.at(-1)).toMatchObject({
        netCents: 0,
        giftCount: 0,
      });
      expect(stats.totalDonationsThisMonth).toBe(0);
    },
  );

  it.each(["completed", "succeeded", "success", " Succeeded "])(
    "retains corrected net money for effective settled status %s",
    async (paymentStatus) => {
      mockClient([giftPage([gift(10_000, { refund: 1000 })])], {}, [
        adjustmentPage([
          {
            ...adjustment({ amountCents: 8000, paymentStatus }),
            adjustment_type: "payment_state_correction",
          },
        ]),
      ]);

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(stats.revenueThisMonthCents).toBe(7000);
      expect(stats.givingTrend.months.at(-1)).toMatchObject({
        netCents: 7000,
        giftCount: 1,
      });
      expect(stats.totalDonationsThisMonth).toBe(1);
    },
  );

  it("excludes a prior month's effective failed money and count without changing this month's giving", async () => {
    mockClient(
      [
        giftPage([
          gift(10_000, { id: "prior-gift", at: "2026-10-31T23:59:59Z" }),
          gift(4000, { refund: 1000 }),
        ]),
      ],
      {},
      [
        adjustmentPage([
          {
            ...adjustment(
              { paymentStatus: "failed" },
              { donationId: "prior-gift" },
            ),
            adjustment_type: "payment_state_correction",
          },
        ]),
      ],
    );

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(3000);
    expect(stats.totalDonationsThisMonth).toBe(1);
    expect(stats.givingTrend.months.at(-1)).toMatchObject({
      netCents: 3000,
      giftCount: 1,
    });
    expect(stats.givingTrend.months.at(-2)).toMatchObject({
      month: "2026-10",
      netCents: 0,
      giftCount: 0,
    });
  });

  it("uses the latest applied payment status and ignores a reversed failure correction", async () => {
    mockClient([giftPage([gift(10_000, { refund: 1000 })])], {}, [
      adjustmentPage([
        adjustment(
          { paymentStatus: "completed", amountCents: 8000 },
          { id: "restored", at: "2026-11-09T10:00:00Z" },
        ),
        adjustment({ paymentStatus: "failed" }),
        adjustment(
          { paymentStatus: "failed" },
          { id: "reversed", status: "reversed", at: "2026-11-10T10:00:00Z" },
        ),
      ]),
    ]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(7000);
    expect(stats.givingTrend.months.at(-1)).toMatchObject({
      netCents: 7000,
      giftCount: 1,
    });
    expect(stats.totalDonationsThisMonth).toBe(1);
  });

  it("uses an applied currency correction for the trend and monthly figure without converting cents or rewriting the gift", async () => {
    const original = Object.freeze(gift(10_000, { refund: 1000 }));
    mockClient(
      [giftPage([original, gift(2000, { id: "gift-2", currency: "cad" })])],
      {},
      [adjustmentPage([adjustment({ amountCents: 8000, currency: " cad " })])],
    );

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.givingTrend.currency).toBe("CAD");
    expect(stats.givingTrend.currencies).toEqual(["CAD"]);
    expect(stats.revenueThisMonthCents).toBe(9000);
    expect(stats.givingTrend.months.at(-1)?.netCents).toBe(9000);
    expect(original).toMatchObject({
      amount: 10_000,
      refund_amount: 1000,
      currency: "usd",
    });
  });

  it("keeps original amount and currency when the scoped adjustment read is empty", async () => {
    const missing = adjustmentPage();
    mockClient([giftPage([gift(10_000, { refund: 1000 })])], {}, [missing]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(9000);
    expect(stats.givingTrend.months.at(-1)?.netCents).toBe(9000);
    expect(stats.givingTrend.currency).toBe("USD");
    expect(missing.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(missing.eq).toHaveBeenCalledWith("status", "applied");
    expect(missing.in).toHaveBeenCalledWith("donation_id", ["gift-1"]);
  });

  it("folds applied corrections in time order within each gift's original UTC month, ignoring unapplied and unrelated rows", async () => {
    mockClient(
      [
        giftPage([
          gift(10_000, { refund: 1000 }),
          gift(10_000, {
            id: "gift-2",
            currency: "cad",
            refund: 1000,
            at: "2026-10-31T23:59:59Z",
          }),
        ]),
      ],
      {},
      [
        adjustmentPage([
          adjustment({ amountCents: 8000, currency: "cad" }),
          adjustment(
            { amountCents: 9000, currency: "usd" },
            {
              id: "older",
              at: "2026-11-06T10:00:00Z",
            },
          ),
          adjustment(
            { amountCents: 1, currency: "eur" },
            {
              id: "reversed",
              status: "reversed",
              at: "2026-11-10T10:00:00Z",
            },
          ),
          adjustment(
            { amountCents: 2, currency: "eur" },
            {
              id: "pending",
              status: "pending",
              at: "2026-11-10T10:00:00Z",
            },
          ),
          adjustment(
            { amountCents: 6000 },
            { id: "prior-month", donationId: "gift-2" },
          ),
          adjustment(
            { amountCents: 99, currency: "eur" },
            { id: "unrelated", donationId: "another-gift" },
          ),
        ]),
      ],
    );

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(7000);
    expect(stats.givingTrend.months.at(-1)?.netCents).toBe(7000);
    expect(stats.givingTrend.months.at(-2)).toMatchObject({
      month: "2026-10",
      netCents: 5000,
      giftCount: 1,
    });
    expect(stats.givingTrend.currency).toBe("CAD");
  });

  it("withholds trend totals when an applied currency correction introduces mixed currencies", async () => {
    mockClient([giftPage([gift(1000), gift(2000, { id: "gift-2" })])], {}, [
      adjustmentPage([adjustment({ currency: "cad" })]),
    ]);

    const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

    expect(givingTrend.currency).toBeNull();
    expect(givingTrend.currencies).toEqual(["CAD", "USD"]);
    expect(givingTrend.months.every((month) => month.netCents === null)).toBe(
      true,
    );
    expect(givingTrend.months.at(-1)?.giftCount).toBe(2);
  });

  it.each([null, " "])(
    "keeps a corrected unknown currency (%s) unknown instead of reverting to the original",
    async (currency) => {
      mockClient([giftPage([gift(1000)])], {}, [
        adjustmentPage([adjustment({ currency })]),
      ]);

      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.currency).toBeNull();
      expect(givingTrend.currencies).toEqual(["unknown"]);
      expect(givingTrend.months.at(-1)?.netCents).toBeNull();
    },
  );

  it.each([false, true])(
    "fails the whole read on adjustment errors (after an earlier page: %s)",
    async (hasEarlierPage) => {
      const failed = pageResult({
        data: null,
        error: { message: "Correction page unavailable" },
      });

      mockClient(
        [giftPage([gift(10_000, { refund: 1000 })])],
        {},
        hasEarlierPage
          ? [adjustmentPage([adjustment({ amountCents: 8000 })]), failed]
          : [failed],
      );

      await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
        "Correction page unavailable",
      );
      expect(failed.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    },
  );

  it("loads every correction past 1,000 rows with stable tenant-scoped paging and an empty terminal page", async () => {
    const first = adjustmentPage(
      Array.from({ length: 1000 }, (_, index) =>
        adjustment({ amountCents: 9000 }, { id: `adjustment-${index}` }),
      ),
    );

    const last = adjustmentPage([
      adjustment(
        { amountCents: 8000, currency: "cad" },
        {
          id: "last",
          at: "2026-11-09T10:00:00Z",
        },
      ),
    ]);

    const end = adjustmentPage();
    mockClient([giftPage([gift(10_000, { refund: 1000 })])], {}, [
      first,
      last,
      end,
    ]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(7000);
    expect(stats.givingTrend.months.at(-1)?.netCents).toBe(7000);
    expect(stats.givingTrend.currency).toBe("CAD");

    for (const page of [first, last, end]) {
      expect(page.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
      expect(page.eq).toHaveBeenCalledWith("status", "applied");
      expect(page.in).toHaveBeenCalledWith("donation_id", ["gift-1"]);
      expect(page.order).toHaveBeenCalledWith("created_at", {
        ascending: true,
      });
      expect(page.order).toHaveBeenCalledWith("id", { ascending: true });
    }

    expect(first.range).toHaveBeenCalledWith(0, 999);
    expect(last.range).toHaveBeenCalledWith(1000, 1999);
    expect(end.range).toHaveBeenCalledWith(1001, 2000);
  });

  it("bounds adjustment requests to the loaded gift IDs in chunks, preserving the correction in the last chunk", async () => {
    const gifts = Array.from({ length: 151 }, (_, index) =>
      gift(100, { id: `gift-${index}` }),
    );

    gifts[150] = gift(10_000, { id: "gift-150", refund: 1000 });
    const first = adjustmentPage();

    const second = adjustmentPage([
      adjustment({ amountCents: 8000 }, { donationId: "gift-150" }),
    ]);

    const end = adjustmentPage();
    mockClient([giftPage(gifts)], {}, [first, second, end]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(22_000);
    expect(stats.givingTrend.months.at(-1)?.netCents).toBe(22_000);
    expect(first.in).toHaveBeenCalledWith(
      "donation_id",
      gifts.slice(0, 150).map((row) => row.id),
    );

    for (const page of [second, end]) {
      expect(page.in).toHaveBeenCalledWith("donation_id", ["gift-150"]);
      expect(page.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    }
  });

  it.each([8000.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects corrected money that is not safe integer cents (%s)",
    async (amountCents) => {
      mockClient([giftPage([gift(10_000)])], {}, [
        adjustmentPage([adjustment({ amountCents })]),
      ]);

      await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
        "safe integer cents",
      );
    },
  );

  it("rejects a monthly sum beyond safe integer cents rather than rounding corrected money", async () => {
    mockClient([giftPage([gift(100), gift(1, { id: "gift-2" })])], {}, [
      adjustmentPage([adjustment({ amountCents: Number.MAX_SAFE_INTEGER })]),
    ]);

    await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
      "safe integer cents",
    );
  });

  it("adds every settled gift past the 1,000-row page limit with tenant-scoped stable paging", async () => {
    const firstPage = giftPage(
      Array.from({ length: 1000 }, () => gift(100, { refund: 0 })),
    );

    const secondPage = giftPage([gift(500, { refund: 100 })]);

    const from = mockClient([firstPage, secondPage], {
      donors: 3,
    });

    const stats = await getDashboardStats(activeClient, "tenant-1");
    expect(stats.revenueThisMonthCents).toBe(100_400);

    for (const page of [firstPage, secondPage]) {
      expect(page.select).toHaveBeenCalledWith(
        "id,amount,refund_amount,currency,status,gift_date,created_at",
      );
      expect(page.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
      expect(page.order).toHaveBeenCalledWith("id", { ascending: true });
      expect(page.in).not.toHaveBeenCalledWith("status", SETTLED);
      // The trend window opens on the 1st, 12 full months back, in UTC.
      expect(page.or).toHaveBeenCalledWith(
        "gift_date.gte.2025-11-01,and(gift_date.is.null,created_at.gte.2025-11-01T00:00:00.000Z)",
      );
    }

    expect(firstPage.range).toHaveBeenCalledWith(0, 999);
    expect(secondPage.range).toHaveBeenCalledWith(1000, 1999);
    expect(from).toHaveBeenCalledTimes(3);
  });

  it("applies corrections to gifts loaded after the first donation page", async () => {
    const first = giftPage(
      Array.from({ length: 1000 }, (_, index) =>
        gift(100, { id: `gift-${index}` }),
      ),
    );

    const last = giftPage([gift(10_000, { id: "gift-1000", refund: 1000 })]);
    mockClient([first, last], {}, [
      ...Array.from({ length: 6 }, () => adjustmentPage()),
      adjustmentPage([
        adjustment({ amountCents: 8000 }, { donationId: "gift-1000" }),
      ]),
      adjustmentPage(),
    ]);

    const stats = await getDashboardStats(activeClient, "tenant-1");

    expect(stats.revenueThisMonthCents).toBe(107_000);
    expect(stats.givingTrend.months.at(-1)).toMatchObject({
      netCents: 107_000,
      giftCount: 1001,
    });
    expect(last.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(last.range).toHaveBeenCalledWith(1000, 1999);
  });

  it("throws when a database query returns an error", async () => {
    const queries = [
      pageResult({
        data: null,
        count: 0,
        error: { message: "donor query failed" },
      }),
      count(0),
      giftPage([]),
      count(0),
    ];

    dashboardClient(queries, []);

    await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
      "donor query failed",
    );
  });

  it.each([
    { data: null },
    { data: { rows: [] } },
    { data: [gift(200), { ...gift(300), amount: "300" }] },
    { data: [gift(200), { ...gift(300), id: null }] },
  ])("refuses a malformed second gift page %j", async ({ data }) => {
    mockClient([
      giftPage(
        Array.from({ length: 1000 }, (_, index) =>
          gift(100, { id: String(index) }),
        ),
      ),
      pageResult({ data, error: null }),
    ]);
    await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
      "Failed to load settled giving.",
    );
  });

  it.each([
    { data: null },
    {
      data: [
        adjustment({ amountCents: 123 }),
        { ...adjustment({}), donation_id: null },
      ],
    },
  ])("refuses a malformed correction page %j", async ({ data }) => {
    mockClient([giftPage([gift(100)])], {}, [
      pageResult({ data, error: null }),
    ]);
    await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
      "Failed to load contribution corrections.",
    );
  });

  it("does not report a partial total or trend when a later page fails", async () => {
    mockClient(
      [
        giftPage(
          Array.from({ length: 1000 }, (_, index) =>
            gift(100, { at: index % 2 ? THIS_MONTH : "2026-03-02T00:00:00Z" }),
          ),
        ),
        pageResult({
          data: null,
          error: { message: "Revenue page unavailable" },
        }),
      ],
      {},
    );
    await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
      "Revenue page unavailable",
    );
  });

  it("fetches the terminal empty page when the window has exactly 1,000 gifts", async () => {
    const emptyPage = giftPage([]);
    mockClient(
      [giftPage(Array.from({ length: 1000 }, () => gift(100))), emptyPage],
      {},
    );
    expect(
      (await getDashboardStats(activeClient, "tenant-1")).revenueThisMonthCents,
    ).toBe(100_000);
    expect(emptyPage.range).toHaveBeenCalledWith(1000, 1999);
  });

  describe("giving trend", () => {
    it("returns the last 12 full UTC months, then the current month so far", async () => {
      mockClient([giftPage([])]);
      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.periodStart).toBe("2025-11-01T00:00:00.000Z");
      expect(givingTrend.asOf).toBe(NOW);
      expect(givingTrend.months.map((month) => month.month)).toEqual([
        "2025-11",
        "2025-12",
        "2026-01",
        "2026-02",
        "2026-03",
        "2026-04",
        "2026-05",
        "2026-06",
        "2026-07",
        "2026-08",
        "2026-09",
        "2026-10",
        "2026-11",
      ]);
      expect(givingTrend.months.map((month) => month.soFar)).toEqual([
        ...Array.from({ length: 12 }, () => false),
        true,
      ]);
    });

    it("crosses the year boundary in January", async () => {
      vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
      const firstPage = giftPage([]);
      mockClient([firstPage]);
      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.periodStart).toBe("2026-01-01T00:00:00.000Z");
      expect(givingTrend.months[0]?.month).toBe("2026-01");
      expect(givingTrend.months.at(-1)).toMatchObject({
        month: "2027-01",
        soFar: true,
      });
      expect(firstPage.or).toHaveBeenCalledWith(
        "gift_date.gte.2026-01-01,and(gift_date.is.null,created_at.gte.2026-01-01T00:00:00.000Z)",
      );
    });

    it("nets refunds per month and keeps empty months at zero", async () => {
      mockClient([
        giftPage([
          gift(5000, { refund: 1000, at: "2026-02-10T10:00:00.000Z" }),
          gift(2500, { at: "2026-02-28T23:00:00.000Z" }),
          gift(700, { refund: 900, at: "2026-06-01T00:00:00.000Z" }),
          gift(1200, { at: THIS_MONTH }),
        ]),
      ]);

      const { givingTrend, revenueThisMonthCents } = await getDashboardStats(
        activeClient,
        "tenant-1",
      );

      const byMonth = Object.fromEntries(
        givingTrend.months.map((month) => [month.month, month]),
      );

      expect(byMonth["2026-02"]).toMatchObject({
        netCents: 6500,
        giftCount: 2,
      });
      // A full refund nets to zero but still counts as a settled gift.
      expect(byMonth["2026-06"]).toMatchObject({ netCents: 0, giftCount: 1 });
      expect(byMonth["2026-03"]).toMatchObject({ netCents: 0, giftCount: 0 });
      expect(byMonth["2026-11"]).toMatchObject({
        netCents: 1200,
        giftCount: 1,
        soFar: true,
      });
      // Home's "Net giving this month" and the current bar agree.
      expect(revenueThisMonthCents).toBe(byMonth["2026-11"]?.netCents);
      expect(givingTrend.currency).toBe("USD");
      expect(givingTrend.currencies).toEqual(["USD"]);
    });

    it("buckets by the UTC month, whatever offset the timestamp carries", async () => {
      mockClient([
        giftPage([
          gift(100, { at: "2026-10-31T23:59:59.999Z" }),
          // 01:30 on 1 November at UTC+2 is still 31 October in UTC.
          gift(200, { at: "2026-11-01T01:30:00+02:00" }),
          gift(400, { at: "2026-11-01T00:00:00.000Z" }),
          gift(800, { at: "2025-11-01T00:00:00+00:00" }),
        ]),
      ]);

      const { givingTrend, revenueThisMonthCents } = await getDashboardStats(
        activeClient,
        "tenant-1",
      );

      const net = Object.fromEntries(
        givingTrend.months.map((month) => [month.month, month.netCents]),
      );

      expect(net["2026-10"]).toBe(300);
      expect(net["2026-11"]).toBe(400);
      expect(net["2025-11"]).toBe(800);
      expect(revenueThisMonthCents).toBe(400);
    });

    it("says when currencies are mixed instead of adding them together", async () => {
      mockClient([
        giftPage([
          gift(1000, { currency: "usd", at: "2026-09-03T00:00:00.000Z" }),
          gift(2000, { currency: "cad", at: "2026-09-04T00:00:00.000Z" }),
          gift(3000, { currency: "usd", at: THIS_MONTH }),
        ]),
      ]);
      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.currency).toBeNull();
      expect(givingTrend.currencies).toEqual(["CAD", "USD"]);
      expect(givingTrend.months.every((month) => month.netCents === null)).toBe(
        true,
      );

      const september = givingTrend.months.find(
        (month) => month.month === "2026-09",
      );

      expect(september?.giftCount).toBe(2);
    });

    it("does not total months when a gift has no currency", async () => {
      mockClient([
        giftPage([
          gift(1000, { currency: "usd" }),
          gift(500, { currency: " " }),
        ]),
      ]);
      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.currency).toBeNull();
      expect(givingTrend.currencies).toEqual(["USD", "unknown"]);
      expect(givingTrend.months.at(-1)).toMatchObject({
        netCents: null,
        giftCount: 2,
      });
    });

    it("keeps a gift stamped after now in the current month, as Net giving this month does", async () => {
      mockClient([giftPage([gift(900, { at: "2026-12-02T00:00:00.000Z" })])]);

      const { givingTrend, revenueThisMonthCents } = await getDashboardStats(
        activeClient,
        "tenant-1",
      );

      expect(givingTrend.months.at(-1)?.netCents).toBe(900);
      expect(revenueThisMonthCents).toBe(900);
    });

    it("reports no currency and zero months when nothing settled", async () => {
      mockClient([giftPage([])]);
      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.currency).toBeNull();
      expect(givingTrend.currencies).toEqual([]);
      expect(givingTrend.months).toHaveLength(13);
      expect(
        givingTrend.months.every(
          (month) => month.netCents === 0 && month.giftCount === 0,
        ),
      ).toBe(true);
    });

    it("rejects a gift whose timestamp cannot be placed in a month", async () => {
      mockClient([giftPage([gift(100, { at: "not a date" })])]);
      await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
        "unreadable gift date",
      );
    });
  });

  describe("kept monthly totals", () => {
    function homeClient(options: {
      months?: unknown;
      monthsLater?: unknown;
      monthsError?: { message: string };
      lines?: ReturnType<typeof postedLines>;
      linesError?: { message: string };
      legacy?: GiftRow[];
    }) {
      return dashboardClient(
        [count(3), count(2), giftPage(options.legacy ?? []), count(4)],
        [adjustmentPage()],
        options,
      );
    }

    const calls = (spies: { requests: () => number }) => spies.requests();

    const giftOn = (giftDate: string, cents: number, currency = "usd") =>
      postedLines(1, giftDate).map((line) => ({
        ...line,
        posted_gift_id: `${giftDate}-${currency}-${cents}`,
        effective_amount_cents: cents,
        currency,
      }));

    it("answers the home in as many Data API calls however many posted lines exist, once the organization's months are recorded, and reads only the lines of the days to come", async () => {
      const spies = homeClient({
        months: keptMonths([
          {
            month_start: "2026-11-01",
            currency: "usd",
            designated_cents: 137_500,
            designated_gift_count: 2750,
          },
        ]),
        lines: postedLines(5500),
        legacy: [gift(1000, { id: "legacy-1" })],
      });

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(calls(spies)).toBe(5);
      expect(spies.lineReads).toEqual([
        { p_date_from: "2026-11-12", p_date_to: "2026-11-30" },
      ]);
      expect(stats).toMatchObject({
        crmRecordCount: 3,
        totalMissionaries: 2,
        activeFundsCount: 4,
        totalDonationsThisMonth: 2751,
        revenueThisMonthCents: 138_500,
      });
    });

    it("shows the same figures from the kept months as from the posted lines they total", async () => {
      const lines = [
        ...postedLines(4, "2026-11-03"),
        ...postedLines(2, "2026-02-28").map((line) => ({
          ...line,
          posted_gift_id: "february",
          effective_amount_cents: 700,
        })),
        ...postedLines(2, "2025-10-31").map((line) => ({
          ...line,
          posted_gift_id: "before-window",
        })),
        ...postedLines(2, "2026-05-10").map((line) => ({
          ...line,
          posted_gift_id: "refunded",
          effective_amount_cents: 0,
        })),
      ];

      homeClient({ lines, legacy: [gift(250, { id: "legacy-1" })] });
      const fromLines = await getDashboardStats(activeClient, "tenant-1");

      homeClient({
        months: keptMonths([
          {
            month_start: "2026-02-01",
            currency: "usd",
            designated_cents: 1400,
            designated_gift_count: 1,
          },
          {
            month_start: "2026-05-01",
            currency: "usd",
            designated_cents: 0,
            designated_gift_count: 0,
          },
          {
            month_start: "2026-11-01",
            currency: "usd",
            designated_cents: 200,
            designated_gift_count: 2,
          },
        ]),
        legacy: [gift(250, { id: "legacy-1" })],
      });
      const fromMonths = await getDashboardStats(activeClient, "tenant-1");

      expect(fromMonths).toEqual(fromLines);
      expect(fromMonths.givingTrend.currency).toBe("USD");
      expect(
        fromMonths.givingTrend.months.find((m) => m.month === "2026-02"),
      ).toMatchObject({
        giftCount: 1,
        netCents: 1400,
      });
    });

    it("keeps reading the posted lines while the organization's months are not recorded complete", async () => {
      const { rpc } = homeClient({ months: NOT_READY, lines: postedLines(4) });

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(rpc).toHaveBeenCalledWith(
        "posted_gift_effective_lines_for_staff",
        {
          p_date_from: "2025-11-01",
          p_date_to: "2026-11-11",
        },
      );
      expect(stats).toMatchObject({
        totalDonationsThisMonth: 2,
        revenueThisMonthCents: 200,
      });
    });

    describe("a gift dated after today", () => {
      const november = (designated_cents: number, gifts: number) => ({
        month_start: "2026-11-01",
        currency: "usd",
        designated_cents,
        designated_gift_count: gifts,
      });

      it("is not in this month's giving, and a gift dated today is, from the kept months and from the posted lines alike", async () => {
        const lines = [
          ...giftOn("2026-11-11", 600),
          ...giftOn("2026-11-12", 300),
          ...giftOn("2026-11-30", 50),
        ];

        homeClient({ months: keptMonths([november(950, 3)]), lines });
        const fromMonths = await getDashboardStats(activeClient, "tenant-1");

        homeClient({ lines });
        const fromLines = await getDashboardStats(activeClient, "tenant-1");

        expect(fromMonths).toMatchObject({
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 600,
        });
        expect(fromMonths.givingTrend.months.at(-1)).toEqual({
          month: "2026-11",
          soFar: true,
          giftCount: 1,
          netCents: 600,
        });
        expect(fromLines).toEqual(fromMonths);
      });

      it("counts by itself when its day arrives", async () => {
        vi.setSystemTime(new Date("2026-11-12T00:00:00.000Z"));
        homeClient({
          months: keptMonths([november(950, 3)]),
          lines: [
            ...giftOn("2026-11-11", 600),
            ...giftOn("2026-11-12", 300),
            ...giftOn("2026-11-30", 50),
          ],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 2,
          revenueThisMonthCents: 900,
        });
      });

      it("is taken from its own currency, which the trend then no longer names", async () => {
        homeClient({
          months: keptMonths([
            november(600, 1),
            { ...november(700, 1), currency: "cad" },
          ]),
          lines: [
            ...giftOn("2026-11-11", 600),
            ...giftOn("2026-11-20", 700, "cad"),
          ],
        });

        const stats = await getDashboardStats(activeClient, "tenant-1");

        expect(stats).toMatchObject({
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 600,
          givingTrend: { currency: "USD", currencies: ["USD"] },
        });
      });

      it("counts a gift split over two funds once", async () => {
        homeClient({
          months: keptMonths([november(1000, 2)]),
          lines: [
            ...giftOn("2026-11-02", 900),
            ...postedLines(2, "2026-11-13"),
          ],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 900,
        });
      });

      it("takes nothing from today's giving when it is posted while the home is being read", async () => {
        const spies = homeClient({
          months: keptMonths([november(600, 1)]),
          monthsLater: keptMonths([november(900, 2)]),
          lines: [...giftOn("2026-11-11", 600), ...giftOn("2026-11-20", 300)],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 600,
        });
        expect(calls(spies)).toBe(5);
      });

      it("is left out through the posted lines when the kept months stop being complete while the home is being read", async () => {
        homeClient({
          months: keptMonths([november(900, 2)]),
          monthsLater: NOT_READY,
          lines: [...giftOn("2026-11-11", 600), ...giftOn("2026-11-20", 300)],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 600,
        });
      });

      it("never takes this month below zero when it is refunded while the home is being read", async () => {
        homeClient({
          months: keptMonths([november(100, 1)]),
          lines: [...giftOn("2026-11-20", 100), ...giftOn("2026-11-21", 250)],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 0,
          revenueThisMonthCents: 0,
        });
      });

      it("is left out of the older gifts too, by its gift date alone", async () => {
        homeClient({
          months: [],
          legacy: [
            gift(100, { id: "today", giftDate: "2026-11-11" }),
            gift(200, { id: "tomorrow", giftDate: "2026-11-12" }),
            gift(400, {
              id: "tomorrow-in-cad",
              giftDate: "2026-11-12",
              currency: "cad",
            }),
            gift(800, { id: "no-gift-date", at: "2026-11-11T23:00:00.000Z" }),
          ],
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).resolves.toMatchObject({
          totalDonationsThisMonth: 2,
          revenueThisMonthCents: 900,
          givingTrend: { currency: "USD", currencies: ["USD"] },
        });
      });

      it("is not looked for while this month has no posted gift", async () => {
        const spies = homeClient({
          months: keptMonths([
            { ...november(500, 1), month_start: "2026-10-01" },
            november(0, 0),
          ]),
        });

        await getDashboardStats(activeClient, "tenant-1");

        expect(spies.lineReads).toEqual([]);
        expect(calls(spies)).toBe(3);
      });

      it("fails the home rather than counting it when its read fails", async () => {
        homeClient({
          months: keptMonths([november(950, 3)]),
          linesError: { message: "posted lines unavailable" },
        });

        await expect(
          getDashboardStats(activeClient, "tenant-1"),
        ).rejects.toThrow("Internal error");
      });
    });

    it("withholds trend totals when the kept months hold two currencies", async () => {
      homeClient({
        months: keptMonths([
          {
            month_start: "2026-10-01",
            currency: "cad",
            designated_cents: 500,
            designated_gift_count: 1,
          },
          {
            month_start: "2026-11-01",
            currency: "usd",
            designated_cents: 900,
            designated_gift_count: 1,
          },
        ]),
      });

      const { givingTrend } = await getDashboardStats(activeClient, "tenant-1");

      expect(givingTrend.currency).toBeNull();
      expect(givingTrend.currencies).toEqual(["CAD", "USD"]);
      expect(givingTrend.months.every((month) => month.netCents === null)).toBe(
        true,
      );
    });

    it("counts the kept month's gifts with designated cents above zero, so a month whose only gift kept nothing but its covered fee shows no gift and no currency, as the posted lines show it", async () => {
      const keptFeeOnly = postedLines(1, "2026-11-03").map((line) => ({
        ...line,
        posted_gift_id: "kept-fee-only",
        effective_amount_cents: 0,
      }));

      homeClient({ lines: keptFeeOnly });
      const fromLines = await getDashboardStats(activeClient, "tenant-1");

      homeClient({
        months: [
          {
            ready: true,
            month_start: "2026-11-01",
            currency: "usd",
            designated_cents: 0,
            fee_cover_cents: 300,
            designated_gift_count: 0,
          },
        ],
      });

      const stats = await getDashboardStats(activeClient, "tenant-1");

      expect(stats).toEqual(fromLines);
      expect(stats.totalDonationsThisMonth).toBe(0);
      expect(stats.revenueThisMonthCents).toBe(0);
      expect(stats.givingTrend.currencies).toEqual([]);
    });

    it("fails the home rather than showing partial giving when the kept months cannot be read", async () => {
      homeClient({ monthsError: { message: "kept months unavailable" } });

      await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
        "kept months unavailable",
      );
    });

    it.each([
      [
        {
          ready: true,
          month_start: "2026-11-01",
          currency: "usd",
          designated_cents: "12",
          designated_gift_count: 1,
          fee_cover_cents: 0,
        },
      ],
      [
        {
          ready: true,
          month_start: null,
          currency: "usd",
          designated_cents: 12,
          designated_gift_count: 1,
          fee_cover_cents: 0,
        },
      ],
    ])("refuses a malformed kept month %j", async (row) => {
      homeClient({ months: [row] });

      await expect(getDashboardStats(activeClient, "tenant-1")).rejects.toThrow(
        "Failed to load settled giving.",
      );
    });
  });
});
