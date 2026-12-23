import { staffGiverRows } from "../../../../packages/api/tests/fixtures/staff-giver-readers";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { standardWorker } from "../../../../packages/api/tests/fixtures/worker-names";
import type { JsonObject } from "../../../../packages/database/types/json";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildAdminCrmExportGroups,
  buildAdminCrmReport,
} from "../../../../packages/api/src/admin/crm/reports/service";

import type { AdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";

type Row = JsonObject & {
  id?: string;
  posted_gift_id?: string;
};

const text = z.coerce.string();

/** PostgREST answers at most `max_rows` rows per request (supabase/config.toml). */
const SERVER_MAX_ROWS = 1000;

function splitTopLevel(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of expression) {
    if (char === "(") {
      depth += 1;
    }

    if (char === ")") {
      depth -= 1;
    }

    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }

  if (current) {
    parts.push(current);
  }

  return parts;
}

function matchesTerm(row: Row, term: string): boolean {
  if (term.startsWith("and(") && term.endsWith(")")) {
    return splitTopLevel(term.slice(4, -1)).every((part) =>
      matchesTerm(row, part),
    );
  }

  const [column, op, ...rest] = term.split(".");
  const value = rest.join(".");
  const cell = row[String(column)];

  if (op === "is") {
    return value === "null" && (cell === null || cell === undefined);
  }

  if (cell === null || cell === undefined) {
    return false;
  }

  const compared = text.parse(cell);

  if (op === "gte") {
    return compared >= value;
  }

  if (op === "lte") {
    return compared <= value;
  }

  if (op === "lt") {
    return compared < value;
  }

  throw new Error(`Unsupported filter term: ${term}`);
}

class QueryBuilder {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private readonly orders: { column: string; ascending: boolean }[] = [];
  private limitCount: number | null = null;
  private rangeWindow: { from: number; to: number } | null = null;

  private readonly rows: Row[];

  constructor(rows: Row[]) {
    this.rows = rows;
  }

  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);

    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push((row) => row[column] !== value);

    return this;
  }

  in(column: string, values: unknown[]) {
    if (values.length > 150) {
      throw new Error("Report lookup exceeded its 150-ID budget");
    }

    this.filters.push((row) => values.includes(row[column]));

    return this;
  }

  gte(column: string, value: string) {
    this.filters.push((row) => text.parse(row[column] ?? "") >= value);

    return this;
  }

  /**
   * The PostgREST or filter in the shape the report builds: comma-separated
   * terms, each col.op.value or and(term,term).
   */
  or(expression: string) {
    const terms = splitTopLevel(expression);
    this.filters.push((row) => terms.some((term) => matchesTerm(row, term)));

    return this;
  }

  lte(column: string, value: string) {
    this.filters.push((row) => text.parse(row[column] ?? "") <= value);

    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push({ ascending: options?.ascending ?? true, column });

    return this;
  }

  limit(count: number) {
    this.limitCount = count;

    return this;
  }

  range(from: number, to: number) {
    this.rangeWindow = { from, to };

    return this;
  }

  resolveRows() {
    let rows = this.rows.filter((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (this.orders.length > 0) {
      rows = [...rows].sort((left, right) => {
        for (const { ascending, column } of this.orders) {
          const compared = text
            .parse(left[column] ?? "")
            .localeCompare(text.parse(right[column] ?? ""));

          if (compared !== 0) {
            return ascending ? compared : -compared;
          }
        }

        return 0;
      });
    }

    if (this.rangeWindow) {
      rows = rows.slice(this.rangeWindow.from, this.rangeWindow.to + 1);
    }

    if (this.limitCount !== null) {
      rows = rows.slice(0, this.limitCount);
    }

    // Like PostgREST, never answer more than max_rows, whatever was asked.
    return rows.slice(0, SERVER_MAX_ROWS);
  }
}

function readRows(query: QueryBuilder, searchParams: URLSearchParams) {
  for (const [column, term] of searchParams) {
    if (column === "select" || column === "offset" || column === "limit") {
      continue;
    }

    if (column === "order") {
      for (const sort of term.split(",")) {
        const [field, direction] = sort.split(".");

        if (!field) {
          throw new Error("Missing order column");
        }

        query.order(field, { ascending: direction !== "desc" });
      }
    } else if (column === "or") {
      query.or(term.slice(1, -1));
    } else if (term.startsWith("eq.")) {
      query.eq(column, term.slice(3));
    } else if (term.startsWith("neq.")) {
      query.neq(column, term.slice(4));
    } else if (term.startsWith("in.(")) {
      query.in(column, term.slice(4, -1).split(","));
    } else if (term.startsWith("gte.")) {
      query.gte(column, term.slice(4));
    } else if (term.startsWith("lte.")) {
      query.lte(column, term.slice(4));
    } else {
      throw new Error(`Unexpected report filter ${column}: ${term}`);
    }
  }

  const offset = searchParams.get("offset");
  const limit = searchParams.get("limit");

  if (offset !== null && limit !== null) {
    query.range(Number(offset), Number(offset) + Number(limit) - 1);
  } else if (limit !== null) {
    query.limit(Number(limit));
  }

  return query.resolveRows();
}

function createSupabaseFixture(tables: Record<string, Row[]>) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);

    if (route === "rpc/posted_gift_effective_lines_for_staff") {
      return Response.json(
        readRows(
          new QueryBuilder(tables.posted_gift_effective_lines ?? []),
          searchParams,
        ),
      );
    }

    if (route === "rpc/staff_contribution_list") {
      const givers = staffGiverRows(
        "staff_contribution_list",
        tables,
        await new Request(input, init).json(),
      );

      return Response.json(
        readRows(new QueryBuilder(givers ?? []), searchParams),
      );
    }

    if (
      route === "donations" &&
      /\*|\b(donor_id|is_anonymous)\b/.test(searchParams.get("select") ?? "*")
    ) {
      return Response.json(
        { code: "42501", message: "permission denied for table donations" },
        { status: 403 },
      );
    }

    if (route.startsWith("rpc/")) {
      throw new Error(`Unexpected RPC ${route}`);
    }

    if (
      route === "missionaries" &&
      (searchParams.get("id")?.split(",").length ?? 0) > 150
    ) {
      throw new Error("Unexpected worker name request");
    }

    return Response.json(
      readRows(new QueryBuilder(tables[route] ?? []), searchParams),
    );
  });
}

function params(
  slice: AdminCrmReportParams["slice"],
  search: string | null = null,
): AdminCrmReportParams {
  return { filters: { dateFrom: null, dateTo: null, search }, slice };
}

let donationSeq = 0;

function donation(overrides: Row) {
  donationSeq += 1;

  return {
    amount: 10_000,
    created_at: `2026-05-01T00:00:${String(donationSeq % 60).padStart(2, "0")}.000Z`,
    currency: "usd",
    donor_id: "donor-1",
    fund_id: "fund-1",
    id: `donation-${String(donationSeq).padStart(6, "0")}`,
    missionary_id: "missionary-1",
    refund_amount: 0,
    status: "completed",
    tenant_id: "tenant-1",
    ...overrides,
  };
}

const funds = [
  { id: "fund-1", name: "General Fund", tenant_id: "tenant-1" },
  { id: "fund-2", name: "Building Fund", tenant_id: "tenant-1" },
];

const missionaries = [
  standardWorker("missionary-1", "tenant-1", "Mina"),
  standardWorker("missionary-2", "tenant-1", "Noah"),
];

async function report(
  slice: AdminCrmReportParams["slice"],
  tables: Record<string, Row[]>,
  options: { search?: string | null; maxDonations?: number } = {},
) {
  return await buildAdminCrmReport({
    maxDonations: options.maxDonations,
    params: params(slice, options.search ?? null),
    sessionClient: createSupabaseFixture({
      funds,
      missionaries,
      ...tables,
    }),
    tenantId: "tenant-1",
  });
}

describe("CRM giving report totals", () => {
  it.each(["donors", "funds", "missionaries"] as const)(
    "fails the export with a 500 for an unresolved %s reference",
    async (slice) => {
      await expect(
        buildAdminCrmExportGroups({
          params: params(slice, null),
          sessionClient: createSupabaseFixture({
            donations: [donation({})],
            donors: [],
            funds: [],
            missionaries: [],
          }),
          tenantId: "tenant-1",
        }),
      ).rejects.toMatchObject({
        name: "ApiHttpError",
        status: 500,
        message: "A report reference could not be resolved for export.",
      });
    },
  );

  it.each(["donors", "funds", "missionaries"] as const)(
    "resolves all %s dimensions across a lookup boundary and discloses a missing label",
    async (slice) => {
      const entries = Array.from({ length: 151 }, (_, i) => ({
        ...standardWorker(`id-${i}`, "tenant-1", `Label ${i}`),
        name: `Label ${i}`,
      }));

      const donations = entries.map(({ id }) =>
        donation({ donor_id: id, fund_id: id, missionary_id: id }),
      );

      const rows = await report(slice, { donations, [slice]: entries });
      expect(rows.completeness.complete).toBe(true);
      expect(rows.rows.map((row) => row.label).sort()).toEqual(
        entries.map((row) => row.name).sort(),
      );

      const partial = await report(slice, {
        donations,
        [slice]: entries.slice(1),
      });

      expect(partial.completeness.complete).toBe(false);
      expect(partial.totals.giftCount).toBe(151);
    },
  );

  it("takes the donor of a gift from the giver reader and keeps the money of a gift whose giver is withheld", async () => {
    const answered = await report("donors", {
      donations: [
        donation({ donor_id: "donor-1" }),
        donation({ donor_id: "donor-2", giver_withheld: true }),
      ],
      donors: [
        { id: "donor-1", name: "Ada", tenant_id: "tenant-1" },
        { id: "donor-2", name: "Ben", tenant_id: "tenant-1" },
      ],
    });

    expect(answered.totals).toMatchObject({
      amountCents: 20_000,
      giftCount: 2,
    });
    expect(answered.rows.map((row) => row.label).toSorted()).toEqual([
      "Ada",
      "Anonymous donor",
    ]);
  });

  it("reads every gift past the server's 1,000-row page and says the total is complete", async () => {
    const donations = Array.from({ length: 2500 }, () => donation({}));

    const result = await report("funds", { donations });

    expect(result.totals.giftCount).toBe(2500);
    expect(result.totals.amountCents).toBe(2500 * 10_000);
    const numericLimit: unknown = expect.any(Number);

    expect(result.completeness).toEqual({
      complete: true,
      donationLimit: numericLimit,
      includedGiftCount: 2500,
    });
  });

  it("flags totals as incomplete when the period has more gifts than the read limit", async () => {
    const donations = Array.from({ length: 30 }, () => donation({}));

    const result = await report("funds", { donations }, { maxDonations: 20 });

    expect(result.totals.giftCount).toBe(20);
    expect(result.completeness).toEqual({
      complete: false,
      donationLimit: 20,
      includedGiftCount: 20,
    });
  });

  it("counts every settled status spelling and leaves unsettled gifts out", async () => {
    const donations = [
      donation({ status: "completed" }),
      donation({ status: "succeeded" }),
      donation({ status: "Succeeded" }),
      donation({ status: "success" }),
      donation({ status: "pending" }),
      donation({ status: "failed" }),
      donation({ status: "refunded" }),
    ];

    const result = await report("funds", { donations });

    expect(result.totals.giftCount).toBe(4);
    expect(result.totals.amountCents).toBe(40_000);
  });

  it("subtracts refunds so giving is net of money returned", async () => {
    const donations = [
      donation({ amount: 10_000, refund_amount: 2500 }),
      // Fully refunded but still marked completed: no money kept, no gift.
      donation({ amount: 5000, refund_amount: 5000 }),
    ];

    const result = await report("funds", { donations });

    expect(result.totals.amountCents).toBe(7500);
    expect(result.totals.giftCount).toBe(1);
  });

  it("applies approved corrections to the amount and the fund", async () => {
    const corrected = donation({ amount: 10_000, fund_id: "fund-1" });
    const reversed = donation({ amount: 4000, fund_id: "fund-1" });

    const result = await report("funds", {
      contribution_adjustments: [
        {
          adjustment_type: "amount_fund",
          created_at: "2026-05-02T00:00:00.000Z",
          donation_id: corrected.id,
          effective_values: { amountCents: 8000, fundId: "fund-2" },
          id: "adjustment-1",
          status: "applied",
          tenant_id: "tenant-1",
        },
        {
          adjustment_type: "amount",
          created_at: "2026-05-02T00:00:00.000Z",
          donation_id: reversed.id,
          effective_values: { amountCents: 1 },
          id: "adjustment-2",
          status: "reversed",
          tenant_id: "tenant-1",
        },
        {
          // Another organization's correction never touches this report.
          adjustment_type: "amount",
          created_at: "2026-05-02T00:00:00.000Z",
          donation_id: reversed.id,
          effective_values: { amountCents: 2 },
          id: "adjustment-3",
          status: "applied",
          tenant_id: "tenant-2",
        },
      ],
      donations: [corrected, reversed],
    });

    expect(
      result.rows.map((row) => [row.label, row.amountCents, row.giftCount]),
    ).toEqual([
      ["Building Fund", 8000, 1],
      ["General Fund", 4000, 1],
    ]);
    expect(result.totals.amountCents).toBe(12_000);
  });

  it("decides settled gifts by their corrected payment state, not the stored status", async () => {
    const pendingSettled = donation({ amount: 7000, status: "pending" });
    const failedSettled = donation({ amount: 2000, status: "failed" });
    const completedFailed = donation({ amount: 9000, status: "completed" });

    const paymentCorrection = (
      donationId: string,
      paymentStatus: string,
      id: string,
    ) => ({
      adjustment_type: "payment_state_correction",
      created_at: "2026-05-02T00:00:00.000Z",
      donation_id: donationId,
      effective_values: { paymentStatus },
      id,
      status: "applied",
      tenant_id: "tenant-1",
    });

    const result = await report("funds", {
      contribution_adjustments: [
        paymentCorrection(pendingSettled.id, "completed", "adjustment-p"),
        paymentCorrection(failedSettled.id, "completed", "adjustment-f"),
        paymentCorrection(completedFailed.id, "failed", "adjustment-c"),
      ],
      donations: [pendingSettled, failedSettled, completedFailed],
    });

    expect(result.totals.giftCount).toBe(2);
    expect(result.totals.amountCents).toBe(9000);
    expect(
      result.rows.map((row) => [row.label, row.amountCents, row.giftCount]),
    ).toEqual([["General Fund", 9000, 2]]);
  });

  it("splits a reallocated gift across its corrected funds", async () => {
    const split = donation({ amount: 10_000, fund_id: "fund-1" });

    const result = await report("funds", {
      contribution_adjustments: [
        {
          adjustment_type: "allocation",
          created_at: "2026-05-02T00:00:00.000Z",
          donation_id: split.id,
          effective_values: {
            designationLines: [
              {
                amountCents: 6000,
                fundId: "fund-1",
                id: "line-1",
                memo: null,
                missionaryId: null,
              },
              {
                amountCents: 4000,
                fundId: "fund-2",
                id: "line-2",
                memo: null,
                missionaryId: null,
              },
            ],
          },
          id: "adjustment-1",
          status: "applied",
          tenant_id: "tenant-1",
        },
      ],
      donations: [split],
    });

    expect(result.rows.map((row) => [row.label, row.amountCents])).toEqual([
      ["General Fund", 6000],
      ["Building Fund", 4000],
    ]);
    // One gift, even though it lands in two funds.
    expect(result.totals.giftCount).toBe(1);
    expect(result.totals.amountCents).toBe(10_000);
  });

  it("counts each donor once when they gave to several funds", async () => {
    const donations = ["donor-1", "donor-2", "donor-3"].flatMap((donorId) => [
      donation({ donor_id: donorId, fund_id: "fund-1" }),
      donation({ donor_id: donorId, fund_id: "fund-2" }),
    ]);

    const result = await report("funds", { donations });

    expect(result.rows.map((row) => row.donorCount)).toEqual([3, 3]);
    expect(result.totals.donorCount).toBe(3);
    expect(result.totals.giftCount).toBe(6);
  });

  it("counts each donor once across missionaries", async () => {
    const donations = ["donor-1", "donor-2"].flatMap((donorId) => [
      donation({ donor_id: donorId, missionary_id: "missionary-1" }),
      donation({ donor_id: donorId, missionary_id: "missionary-2" }),
    ]);

    const result = await report("missionaries", { donations });

    expect(result.totals.donorCount).toBe(2);
  });

  it("totals only the rows a search leaves visible", async () => {
    const donations = [
      donation({ donor_id: "donor-1", fund_id: "fund-1" }),
      donation({ donor_id: "donor-2", fund_id: "fund-2" }),
    ];

    const result = await report("funds", { donations }, { search: "build" });

    expect(result.rows.map((row) => row.label)).toEqual(["Building Fund"]);
    expect(result.totals).toMatchObject({
      amountCents: 10_000,
      donorCount: 1,
      giftCount: 1,
      rowCount: 1,
    });
  });

  it("never counts another organization's gifts", async () => {
    const donations = [
      donation({}),
      donation({ tenant_id: "tenant-2", amount: 99_999 }),
    ];

    const result = await report("funds", { donations });

    expect(result.totals.amountCents).toBe(10_000);
  });
});

describe("CRM report period", () => {
  it("keeps a calendar-date bound as that date", async () => {
    const { parseAdminCrmReportParams } =
      await import("../../../../packages/api/src/admin/crm/reports/query");

    const parsed = parseAdminCrmReportParams(
      new URLSearchParams({ dateFrom: "2026-01-01", slice: "funds" }),
    );

    expect(parsed.filters.dateFrom).toBe("2026-01-01");
  });

  it("puts a gift in the period of its gift date, not when it was entered", async () => {
    const thisYear = donation({
      amount: 1000,
      gift_date: "2026-03-02",
      created_at: "2026-03-02T10:00:00.000Z",
    });

    const importedOld = donation({
      amount: 2000,
      gift_date: "2025-12-15",
      created_at: "2026-05-01T10:00:00.000Z",
    });

    const backdatedIn = donation({
      amount: 4000,
      gift_date: "2026-01-05",
      created_at: "2025-12-20T10:00:00.000Z",
    });

    const legacyNoDate = donation({
      amount: 8000,
      gift_date: null,
      created_at: "2026-02-01T10:00:00.000Z",
    });

    const legacyOld = donation({
      amount: 16_000,
      gift_date: null,
      created_at: "2025-06-01T10:00:00.000Z",
    });

    const result = await buildAdminCrmReport({
      params: {
        filters: { dateFrom: "2026-01-01", dateTo: null, search: null },
        slice: "funds",
      },
      sessionClient: createSupabaseFixture({
        funds,
        missionaries,
        donations: [
          thisYear,
          importedOld,
          backdatedIn,
          legacyNoDate,
          legacyOld,
        ],
      }),
      tenantId: "tenant-1",
    });

    // This year's dated gift, the backdated one and the undated legacy gift
    // entered this year; not the prior-year import or the old legacy gift.
    expect(result.totals.amountCents).toBe(1000 + 4000 + 8000);
    expect(result.totals.giftCount).toBe(3);
  });

  it("carries canonical gift_date into lastGiftAt and falls back to created_at only when gift_date is absent", async () => {
    const backdatedFundA = donation({
      amount: 10_000,
      fund_id: "fund-1",
      gift_date: "2026-01-15",
      created_at: "2026-03-20T12:00:00.000Z",
    });

    const newerGiftOlderEntryFundB = donation({
      amount: 5000,
      fund_id: "fund-2",
      gift_date: "2026-02-10",
      created_at: "2026-02-11T08:00:00.000Z",
    });

    const undatedFallback = donation({
      amount: 2500,
      fund_id: "fund-3",
      gift_date: null,
      created_at: "2026-01-25T15:30:00.000Z",
    });

    const result = await report("funds", {
      funds: [
        ...funds,
        { id: "fund-3", name: "Undated Fund", tenant_id: "tenant-1" },
      ],
      donations: [backdatedFundA, newerGiftOlderEntryFundB, undatedFallback],
    });

    const byId = new Map(result.rows.map((row) => [row.id, row]));
    const firstDate = z.string().parse(byId.get("fund-1")?.lastGiftAt);
    const secondDate = z.string().parse(byId.get("fund-2")?.lastGiftAt);
    expect(firstDate).toBe("2026-01-15T00:00:00.000Z");
    expect(secondDate).toBe("2026-02-10T00:00:00.000Z");
    expect(byId.get("fund-3")?.lastGiftAt).toBe("2026-01-25T15:30:00.000Z");
    expect(new Date(secondDate).getTime()).toBeGreaterThan(
      new Date(firstDate).getTime(),
    );
  });
});

describe("CRM giving report currency qualification across all groupings", () => {
  const donors = [
    {
      id: "donor-1",
      name: "Elena Rossi",
      organization: null,
      status: "active",
      tenant_id: "tenant-1",
    },
    {
      id: "donor-2",
      name: "Kenji Sato",
      organization: null,
      status: "active",
      tenant_id: "tenant-1",
    },
  ];

  it.each(["funds", "missionaries", "donors"] as const)(
    "qualifies EUR-only giving on %s rows and top-level totals",
    async (slice) => {
      const result = await report(slice, {
        donors,
        donations: [
          donation({
            amount: 10_000,
            currency: "eur",
            donor_id: "donor-1",
            fund_id: "fund-1",
            missionary_id: "missionary-1",
          }),
          donation({
            amount: 5000,
            currency: "EUR",
            donor_id: "donor-2",
            fund_id: "fund-2",
            missionary_id: "missionary-2",
          }),
        ],
      });

      expect(result.totals).toMatchObject({
        amountCents: 15_000,
        giftCount: 2,
        donorCount: 2,
        currency: "EUR",
        currencies: ["EUR"],
        hasMixedCurrencies: false,
        hasUnknownCurrency: false,
      });

      for (const row of result.rows) {
        expect(row.metadata).toMatchObject({
          currencies: ["eur"],
          currency: "EUR",
          hasMixedCurrencies: false,
          hasUnknownCurrency: false,
        });
      }
    },
  );

  it.each(["funds", "missionaries", "donors"] as const)(
    "qualifies mixed USD and EUR giving on %s rows and top-level totals while preserving counts",
    async (slice) => {
      const result = await report(slice, {
        donors,
        donations: [
          donation({
            amount: 10_000,
            currency: "usd",
            donor_id: "donor-1",
            fund_id: "fund-1",
            missionary_id: "missionary-1",
          }),
          donation({
            amount: 10_000,
            currency: "eur",
            donor_id: "donor-1",
            fund_id: "fund-1",
            missionary_id: "missionary-1",
          }),
        ],
      });

      expect(result.totals).toMatchObject({
        giftCount: 2,
        donorCount: 1,
        currency: null,
        currencies: ["EUR", "USD"],
        hasMixedCurrencies: true,
        hasUnknownCurrency: false,
      });
      expect(result.rows[0]?.metadata).toMatchObject({
        currencies: ["eur", "usd"],
        currency: null,
        hasMixedCurrencies: true,
        hasUnknownCurrency: false,
      });
    },
  );

  it.each(["funds", "missionaries", "donors"] as const)(
    "flags unknown currency on %s rows and top-level totals instead of assuming USD",
    async (slice) => {
      const result = await report(slice, {
        donors,
        donations: [
          donation({
            amount: 10_000,
            currency: null,
            donor_id: "donor-1",
            fund_id: "fund-1",
            missionary_id: "missionary-1",
          }),
        ],
      });

      expect(result.totals).toMatchObject({
        giftCount: 1,
        donorCount: 1,
        currency: null,
        currencies: ["unknown"],
        hasUnknownCurrency: true,
      });
      expect(result.rows[0]?.metadata).toMatchObject({
        currencies: ["unknown"],
        currency: null,
        hasUnknownCurrency: true,
      });
    },
  );

  it.each(["funds", "missionaries", "donors"] as const)(
    "carries zero-decimal JPY currency metadata on %s rows and top-level totals",
    async (slice) => {
      const result = await report(slice, {
        donors,
        donations: [
          donation({
            amount: 5000,
            currency: "jpy",
            donor_id: "donor-2",
            fund_id: "fund-1",
            missionary_id: "missionary-1",
          }),
        ],
      });

      expect(result.totals).toMatchObject({
        amountCents: 5000,
        giftCount: 1,
        currency: "JPY",
        currencies: ["JPY"],
        hasMixedCurrencies: false,
        hasUnknownCurrency: false,
      });
      expect(result.rows[0]?.metadata).toMatchObject({
        currencies: ["jpy"],
        currency: "JPY",
        hasMixedCurrencies: false,
        hasUnknownCurrency: false,
      });
    },
  );
});
