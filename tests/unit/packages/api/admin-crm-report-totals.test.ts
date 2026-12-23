import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { JsonObject } from "../../../../packages/database/types/json";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildAdminCrmExportGroups,
  buildAdminCrmReport,
} from "../../../../packages/api/src/admin/crm/reports/service";
import { parseAdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";
import { ownRows } from "./admin/organization-funds-fixture";
import { staffReportAnswer } from "./admin/staff-report-document";

import type { GivingReportSlice } from "../../../../packages/api/src/admin/crm/reports/snapshot";

type Row = JsonObject;

function reportSession(tables: Record<string, Row[]>) {
  const requests: JsonObject[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (pathname !== "/rest/v1/rpc/staff_giving_report_snapshot") {
      throw new Error(`Unexpected report request ${pathname}`);
    }

    const body = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    requests.push(body);

    return staffReportAnswer(ownRows(tables, "tenant-1"), body);
  });

  return { client, requests };
}

function params(slice: GivingReportSlice, search: string | null = null) {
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
    gift_date: "2026-05-01",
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
  {
    id: "missionary-1",
    profile: { display_name: "Mina" },
    tenant_id: "tenant-1",
  },
  {
    id: "missionary-2",
    profile: { display_name: "Noah" },
    tenant_id: "tenant-1",
  },
];

async function report(
  slice: GivingReportSlice,
  tables: Record<string, Row[]>,
  options: { search?: string | null; maxDonations?: number } = {},
) {
  return await buildAdminCrmReport({
    maxDonations: options.maxDonations,
    params: params(slice, options.search ?? null),
    sessionClient: reportSession({ funds, missionaries, ...tables }).client,
    tenantId: "tenant-1",
  });
}

describe("CRM giving report totals", () => {
  it.each(["donors", "funds", "missionaries"] as const)(
    "fails the export for an unresolved %s reference",
    async (slice) => {
      await expect(
        buildAdminCrmExportGroups({
          params: params(slice),
          sessionClient: reportSession({ donations: [donation({})] }).client,
          tenantId: "tenant-1",
        }),
      ).rejects.toMatchObject({
        message: "Failed to load the giving report.",
        cause: { code: "55000", message: "report_reference_unresolved" },
      });
    },
  );

  it.each(["donors", "funds", "missionaries"] as const)(
    "names every one of the %s and discloses a missing label",
    async (slice) => {
      const entries = Array.from({ length: 151 }, (_, i) => ({
        id: `id-${i}`,
        name: `Label ${i}`,
        profile: { display_name: `Label ${i}` },
        tenant_id: "tenant-1",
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

      expect(partial.completeness).toMatchObject({
        complete: false,
        withinLimit: true,
      });
      expect(partial.totals.giftCount).toBe(151);
    },
  );

  it("asks for 50,000 gifts and says when that covered the period", async () => {
    const { client, requests } = reportSession({
      funds,
      donations: Array.from({ length: 3 }, () => donation({})),
    });

    const result = await buildAdminCrmReport({
      params: params("funds"),
      sessionClient: client,
      tenantId: "tenant-1",
    });

    expect(requests).toMatchObject([{ p_gift_limit: 50_000 }]);
    expect(result.completeness).toEqual({
      complete: true,
      withinLimit: true,
      donationLimit: 50_000,
      includedGiftCount: 3,
    });
  });

  it("flags totals as incomplete when the period has more gifts than the read limit", async () => {
    const donations = Array.from({ length: 30 }, () => donation({}));

    const result = await report("funds", { donations }, { maxDonations: 20 });

    expect(result.totals.giftCount).toBe(20);
    expect(result.completeness).toEqual({
      complete: false,
      withinLimit: false,
      donationLimit: 20,
      includedGiftCount: 20,
    });
  });

  it("says how many rows there are when the answer lists only some of them", async () => {
    const { client } = reportSession({ funds, donations: [] });

    const answer = staffReportAnswer(
      {
        donations: [donation({}), donation({ fund_id: "fund-2" })],
        funds,
      },
      {
        p_slice: "funds",
        p_from: null,
        p_to_exclusive: null,
        p_filters: {
          purpose: "view",
          search: null,
          fundKind: null,
          fundId: null,
        },
        p_gift_limit: 50_000,
      },
    );

    const document = z
      .looseObject({ rows: z.array(z.unknown()) })
      .parse(await answer.json());

    const cut = createFakeSupabaseClient(async () =>
      Response.json({ ...document, rows: document.rows.slice(0, 1) }),
    );

    const read = (sessionClient: typeof cut) =>
      buildAdminCrmReport({
        params: params("funds"),
        sessionClient,
        tenantId: "tenant-1",
      });

    await expect(read(cut)).resolves.toMatchObject({
      rowsTruncated: true,
      totals: { amountCents: 20_000, rowCount: 2 },
    });
    await expect(read(client)).resolves.toMatchObject({ rowsTruncated: false });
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
});

describe("CRM report period", () => {
  it("keeps a calendar-date bound as that date", () => {
    const parsed = parseAdminCrmReportParams(
      new URLSearchParams({ dateFrom: "2026-01-01", slice: "funds" }),
    );

    expect(parsed.filters.dateFrom).toBe("2026-01-01");
  });

  it.each([
    ["2026-01-01", "2026-12-31", "2026-01-01", "2027-01-01"],
    ["2028-02-01", "2028-02-28", "2028-02-01", "2028-02-29"],
    [
      "2026-01-01T00:00:00.000Z",
      "2026-03-31T23:59:59.999Z",
      "2026-01-01",
      "2026-04-01",
    ],
    [null, "9999-12-31", null, null],
  ])(
    "asks for the gifts dated from %s to %s, the last day included",
    async (dateFrom, dateTo, from, before) => {
      const { client, requests } = reportSession({});
      await buildAdminCrmReport({
        params: { slice: "funds", filters: { dateFrom, dateTo, search: null } },
        sessionClient: client,
        tenantId: "tenant-1",
      });

      expect(requests).toMatchObject([
        { p_from: from, p_to_exclusive: before },
      ]);
    },
  );

  it("carries the newest gift date of each row into lastGiftAt", async () => {
    const result = await report("funds", {
      donations: [
        donation({ gift_date: "2026-01-15" }),
        donation({ gift_date: "2026-01-02" }),
        donation({ fund_id: "fund-2", gift_date: "2026-02-10" }),
      ],
    });

    expect(
      Object.fromEntries(result.rows.map((row) => [row.id, row.lastGiftAt])),
    ).toEqual({
      "fund-1": "2026-01-15T00:00:00.000Z",
      "fund-2": "2026-02-10T00:00:00.000Z",
    });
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
        amountCents: null,
        amounts: [
          { currency: "EUR", amountCents: 10_000 },
          { currency: "USD", amountCents: 10_000 },
        ],
        giftCount: 2,
        donorCount: 1,
        currency: null,
        currencies: ["EUR", "USD"],
        hasMixedCurrencies: true,
        hasUnknownCurrency: false,
      });
      expect(result.rows[0]?.amountCents).toBeNull();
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
        amountCents: null,
        amounts: [{ currency: null, amountCents: 10_000 }],
        giftCount: 1,
        donorCount: 1,
        currency: null,
        currencies: ["unknown"],
        hasUnknownCurrency: true,
      });
      expect(result.rows[0]?.amountCents).toBeNull();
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
