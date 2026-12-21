import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildAdminCrmExportGroups,
  buildAdminCrmReport,
} from "../../../../packages/api/src/admin/crm/reports/service";
import {
  loadPostedEffectiveLinesForMissionary,
  loadPostedEffectiveLinesForStaff,
  loadPostedEffectiveLinesForTenant,
} from "../../../../packages/api/src/shared/line-based-gifts";

import type { AdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";

const TENANT_A = "0000000a-0000-4000-8000-000000000000";
const TENANT_B = "0000000b-0000-4000-8000-000000000000";
const FUND_A = "000000fa-0000-4000-8000-000000000000";
const FUND_B = "000000fb-0000-4000-8000-000000000000";
const ENTITY = "000000e0-0000-4000-8000-000000000000";
const WORKER_A = "000000c0-0000-4000-8000-000000000000";

const SERVER_MAX_ROWS = 1000;

type LedgerLine = {
  tenant: string;
  gift: string;
  line: number;
  date: string;
  fund: string;
  donor: string;
  cents: number;
};

function giftId(tenantMark: string, n: number) {
  return `${tenantMark}${n.toString(16).padStart(7, "0")}-0000-4000-8000-000000000001`;
}

function dayOf(offset: number) {
  return new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
}

function ledgerOf(
  count: number,
  options: { twoLineEvery?: number; firstCents?: number } = {},
) {
  const lines: LedgerLine[] = [];

  for (let n = 0; n < count; n += 1) {
    const gift = giftId("a", n);
    const date = dayOf(n % 60);
    const cents = (options.firstCents ?? 1000) + n * 3;
    lines.push({
      tenant: TENANT_A,
      gift,
      line: 1,
      date,
      fund: FUND_A,
      donor: `donor-${n % 97}`,
      cents,
    });

    if (options.twoLineEvery !== undefined && n % options.twoLineEvery === 0) {
      lines.push({
        tenant: TENANT_A,
        gift,
        line: 2,
        date,
        fund: FUND_A,
        donor: `donor-${n % 97}`,
        cents: cents + 1,
      });
    }
  }

  for (let n = 0; n < 1200; n += 1) {
    lines.push({
      tenant: TENANT_B,
      gift: giftId("b", n),
      line: 1,
      date: dayOf(n % 45),
      fund: FUND_B,
      donor: `other-${n}`,
      cents: 500_000 + n,
    });
  }

  return lines;
}

function compareText(left: string, right: string) {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

function storedOrder(left: LedgerLine, right: LedgerLine) {
  return (
    compareText(right.date, left.date) ||
    compareText(left.gift, right.gift) ||
    left.line - right.line
  );
}

function keysetOrder(left: LedgerLine, right: LedgerLine) {
  return (
    compareText(right.date, left.date) ||
    compareText(right.gift, left.gift) ||
    right.line - left.line
  );
}

const lineId = (line: LedgerLine) => `${line.gift}#${line.line}`;

function staffReaderRow(line: LedgerLine) {
  return {
    tenant_id: line.tenant,
    posted_gift_id: line.gift,
    fund_id: line.fund,
    missionary_id: WORKER_A,
    legal_entity_id: ENTITY,
    donor_id: line.donor,
    gift_date: line.date,
    currency: "usd",
    effective_amount_cents: line.cents,
    recorded_outside_asym: false,
  };
}

function tenantReaderRow(line: LedgerLine) {
  return {
    ...staffReaderRow(line),
    donation_id: null,
    is_anonymous: false,
    fee_cover_amount_cents: 0,
    posted_at: `${line.date}T12:00:00.000Z`,
  };
}

function staffPageRow(line: LedgerLine) {
  return {
    ...staffReaderRow(line),
    posted_gift_line_id: lineId(line),
    line_number: line.line,
    designation: null,
    is_anonymous: false,
    is_void: false,
  };
}

const keysetBody = z
  .object({
    p_after_date: z.string().nullish(),
    p_after_gift_id: z.string().nullish(),
    p_after_line: z.number().int().nullish(),
    p_take: z.number().int().min(1).max(SERVER_MAX_ROWS),
    p_from: z.null().optional(),
    p_to: z.null().optional(),
    p_donor_id: z.null().optional(),
    p_fund_id: z.null().optional(),
    p_worker_id: z.null().optional(),
  })
  .strict();

const anyBody = z.looseObject({});

const fundLookup = z.string().regex(/^in\.\((.*)\)$/);

function afterGiftCursor(term: string) {
  const match =
    /^\(gift_date\.lt\.(\d{4}-\d{2}-\d{2}),and\(gift_date\.eq\.(\d{4}-\d{2}-\d{2}),posted_gift_id\.gt\.([0-9a-f-]{36})\)\)$/.exec(
      term,
    );

  if (!match || match[1] !== match[2]) {
    throw new Error(`Unexpected gift cursor ${term}`);
  }

  const [, date = "", , gift = ""] = match;

  return (line: LedgerLine) =>
    line.date < date || (line.date === date && line.gift > gift);
}

const GIFT_ORDER =
  "gift_date.desc,posted_gift_id.asc,fund_id.asc.nullslast,missionary_id.asc.nullslast";

type Interruption = (ledger: LedgerLine[]) => void;

function ledgerServer(
  ledger: LedgerLine[],
  options: { interruption?: Interruption } = {},
) {
  let interruption = options.interruption;
  const served = { lines: 0, requests: 0 };

  function interruptOnce() {
    const pending = interruption;
    interruption = undefined;
    pending?.(ledger);
  }

  function tenantLines() {
    return ledger.filter((line) => line.tenant === TENANT_A);
  }

  function answer(rows: LedgerLine[], toRow: (line: LedgerLine) => object) {
    served.lines += rows.length;
    served.requests += 1;
    const body = rows.map(toRow);
    interruptOnce();

    return Response.json(body);
  }

  function offsetPage(searchParams: URLSearchParams) {
    const offset = Number(searchParams.get("offset") ?? "0");

    const limit = Math.min(
      Number(searchParams.get("limit") ?? SERVER_MAX_ROWS),
      SERVER_MAX_ROWS,
    );

    return [...tenantLines()].sort(storedOrder).slice(offset, offset + limit);
  }

  function giftPage(searchParams: URLSearchParams) {
    const order = searchParams.get("order");
    const cursor = searchParams.get("or");
    const limit = Number(searchParams.get("limit"));

    if (
      order !== GIFT_ORDER ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > SERVER_MAX_ROWS ||
      searchParams.has("offset")
    ) {
      throw new Error(`Unexpected gift page ${searchParams.toString()}`);
    }

    const after = cursor === null ? () => true : afterGiftCursor(cursor);

    return [...tenantLines()].filter(after).sort(storedOrder).slice(0, limit);
  }

  const handler: typeof fetch = async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);

    if (route === "rpc/posted_gift_effective_lines_for_staff") {
      await parsePostgrestJsonBody(init, anyBody);

      return answer(offsetPage(searchParams), staffReaderRow);
    }

    if (route === "rpc/staff_posted_lines_page") {
      const body = await parsePostgrestJsonBody(init, keysetBody);

      const cursor = [
        body.p_after_date,
        body.p_after_gift_id,
        body.p_after_line,
      ];

      const given = cursor.filter(
        (part) => part !== null && part !== undefined,
      );

      if (given.length !== 0 && given.length !== 3) {
        throw new Error("Partial keyset cursor");
      }

      const rows = [...tenantLines()]
        .sort(keysetOrder)
        .filter(
          (line) =>
            given.length === 0 ||
            compareText(line.date, String(body.p_after_date)) < 0 ||
            (line.date === body.p_after_date &&
              (compareText(line.gift, String(body.p_after_gift_id)) < 0 ||
                (line.gift === body.p_after_gift_id &&
                  line.line < Number(body.p_after_line)))),
        )
        .slice(0, body.p_take);

      return answer(rows, staffPageRow);
    }

    if (
      route === "rpc/missionary_posted_effective_lines" ||
      route === "rpc/posted_gift_effective_lines_for_tenant"
    ) {
      await parsePostgrestJsonBody(init, anyBody);
      const keyed = searchParams.has("order");

      return answer(
        keyed ? giftPage(searchParams) : offsetPage(searchParams),
        tenantReaderRow,
      );
    }

    if (route === "donations" || route === "contribution_adjustments") {
      return Response.json([]);
    }

    if (route === "funds") {
      const ids = fundLookup.parse(searchParams.get("id")).slice(4, -1);

      return Response.json(
        ids.split(",").flatMap((id) =>
          id === FUND_A
            ? [
                {
                  id,
                  name: "Field Fund",
                  fund_kind: "missionary",
                  restriction_class: null,
                  system_purpose: null,
                },
              ]
            : [],
        ),
      );
    }

    throw new Error(`Unexpected request ${route}?${searchParams.toString()}`);
  };

  return { client: createFakeSupabaseClient(handler), served };
}

function ledgerTotal(ledger: LedgerLine[]) {
  return ledger
    .filter((line) => line.tenant === TENANT_A)
    .reduce((sum, line) => sum + line.cents, 0);
}

function ledgerGiftCount(ledger: LedgerLine[]) {
  return new Set(
    ledger.flatMap((line) => (line.tenant === TENANT_A ? [line.gift] : [])),
  ).size;
}

const FUNDS_REPORT: AdminCrmReportParams = {
  filters: { dateFrom: null, dateTo: null, search: null },
  slice: "funds",
};

const postNewestGift: Interruption = (ledger) => {
  ledger.push({
    tenant: TENANT_A,
    gift: giftId("a", 999_999),
    line: 1,
    date: "2026-12-31",
    fund: FUND_A,
    donor: "late-giver",
    cents: 777_777,
  });
};

const refundNewestGift: Interruption = (ledger) => {
  const newest = ledger
    .filter((line) => line.tenant === TENANT_A)
    .sort(keysetOrder)[0];

  if (!newest) {
    throw new Error("The ledger has no gift to refund");
  }

  newest.cents -= 300;
};

describe("FR-03 staff money report over posted lines changing while it is read", () => {
  it("reads 2,500 posted gifts over three pages as the whole period with the ledger's exact total when nothing changes", async () => {
    const ledger = ledgerOf(2500);
    const { client } = ledgerServer(ledger);

    const report = await buildAdminCrmReport({
      params: FUNDS_REPORT,
      sessionClient: client,
      tenantId: TENANT_A,
    });

    expect(report.totals.amountCents).toBe(ledgerTotal(ledger));
    expect(report.totals.giftCount).toBe(2500);
    expect(report.completeness.complete).toBe(true);
  });

  it.each([
    [
      "a gift posted after the first page shifts the next page by one row",
      postNewestGift,
    ],
    ["a refund corrects a gift already read", refundNewestGift],
  ])(
    "never calls the report complete with a total the ledger does not hold when %s",
    async (_case, interruption) => {
      const ledger = ledgerOf(2500);
      const { client } = ledgerServer(ledger, { interruption });

      const report = await buildAdminCrmReport({
        params: FUNDS_REPORT,
        sessionClient: client,
        tenantId: TENANT_A,
      });

      expect(
        {
          amountCents: report.totals.amountCents,
          complete: report.completeness.complete,
          giftCount: report.totals.giftCount,
        },
        "a report that says it is complete holds every posted gift once, at the ledger's amount after the change",
      ).toEqual({
        amountCents: ledgerTotal(ledger),
        complete: true,
        giftCount: ledgerGiftCount(ledger),
      });
    },
  );

  it("stops reading posted lines at the gift limit, so the read does not grow with the period, and says the totals cover only the newest gifts", async () => {
    const limit = 5;

    async function capped(count: number) {
      const ledger = ledgerOf(count);

      for (let n = 0; n < 6; n += 1) {
        ledger.push({
          tenant: TENANT_A,
          gift: giftId("c", n),
          line: 1,
          date: `2026-11-0${n + 1}`,
          fund: FUND_A,
          donor: "recent-giver",
          cents: 90_000 + n * 11,
        });
      }

      const { client, served } = ledgerServer(ledger);

      const input = {
        maxDonations: limit,
        params: FUNDS_REPORT,
        sessionClient: client,
        tenantId: TENANT_A,
      };

      const report = await buildAdminCrmReport(input);
      const exported = await buildAdminCrmExportGroups(input);

      return { exported, report, servedLines: served.lines };
    }

    const small = await capped(2500);
    const large = await capped(5000);

    const newestFive = [1, 2, 3, 4, 5].reduce(
      (sum, n) => sum + 90_000 + n * 11,
      0,
    );

    for (const { exported, report } of [small, large]) {
      expect(report.totals.amountCents).toBe(newestFive);
      expect(report.completeness).toEqual({
        complete: false,
        donationLimit: limit,
        includedGiftCount: limit,
      });
      expect(
        exported.rows.map((row) => row.completeness),
        "the CSV rows carry the same cut, which the file prints as report_complete and report_gift_limit",
      ).toEqual([report.completeness]);
    }

    expect(
      large.servedLines,
      "a capped read of a period twice as long reads no more posted lines",
    ).toBe(small.servedLines);
  });
});

describe("FR-03 posted line loaders never count a line twice when a gift is posted between pages", () => {
  function linesPerGift(rows: { posted_gift_id: string }[]) {
    const counts = new Map<string, number>();

    for (const row of rows) {
      counts.set(row.posted_gift_id, (counts.get(row.posted_gift_id) ?? 0) + 1);
    }

    return counts;
  }

  it.each([
    [
      "staff",
      (client: ReturnType<typeof ledgerServer>["client"]) =>
        loadPostedEffectiveLinesForStaff(client),
    ],
    [
      "missionary",
      (client: ReturnType<typeof ledgerServer>["client"]) =>
        loadPostedEffectiveLinesForMissionary(client),
    ],
    [
      "tenant",
      (client: ReturnType<typeof ledgerServer>["client"]) =>
        loadPostedEffectiveLinesForTenant(client, { tenantId: TENANT_A }),
    ],
  ])(
    "the %s loader returns every line of each gift it reads exactly once",
    async (_reader, load) => {
      const ledger = ledgerOf(2300, { twoLineEvery: 7 });

      const before = linesPerGift(
        ledger.flatMap((line) =>
          line.tenant === TENANT_A ? [{ posted_gift_id: line.gift }] : [],
        ),
      );

      const { client } = ledgerServer(ledger, { interruption: postNewestGift });
      const rows = await load(client);
      const read = linesPerGift(rows);

      expect(
        [...before].filter(([gift, count]) => read.get(gift) !== count),
        "every gift that existed through the read comes back with all of its lines, once",
      ).toEqual([]);
      expect(
        rows.every((row) => row.tenant_id === TENANT_A),
        "no other organization's lines",
      ).toBe(true);
    },
  );
});
