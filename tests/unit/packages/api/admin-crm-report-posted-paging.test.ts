import { strictReadFetch } from "./admin/organization-funds-fixture";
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

import {
  ApiHttpError,
  toErrorResponse,
} from "../../../../packages/api/src/shared/http-errors";

import type { AdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";

const TENANT_A = "0000000a-0000-4000-8000-000000000000";
const TENANT_B = "0000000b-0000-4000-8000-000000000000";
const FUND_A = "000000fa-0000-4000-8000-000000000000";
const FUND_B = "000000fb-0000-4000-8000-000000000000";
const ENTITY = "000000e0-0000-4000-8000-000000000000";
const WORKER_A = "000000c0-0000-4000-8000-000000000000";

const SERVER_MAX_ROWS = 1000;
const LEGACY_GIFT = "0000001e-0000-4000-8000-000000000001";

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

function extraLines(
  n: number,
  options: { twoLineEvery?: number; linesPerGift?: number },
) {
  if (options.linesPerGift !== undefined) {
    return options.linesPerGift - 1;
  }

  return options.twoLineEvery !== undefined && n % options.twoLineEvery === 0
    ? 1
    : 0;
}

function ledgerOf(
  count: number,
  options: {
    twoLineEvery?: number;
    linesPerGift?: number;
    firstCents?: number;
  } = {},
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

    for (let extra = 1; extra <= extraLines(n, options); extra += 1) {
      lines.push({
        tenant: TENANT_A,
        gift,
        line: 1 + extra,
        date,
        fund: FUND_A,
        donor: `donor-${n % 97}`,
        cents: cents + extra,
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

type LegacyRow = {
  id: string;
  donor_id: string;
  missionary_id: null;
  fund_id: string;
  amount: number;
  refund_amount: number;
  status: string;
  currency: string;
  is_anonymous: boolean;
  gift_date: string;
  created_at: string;
};

function ledgerServer(
  ledger: LedgerLine[],
  options: {
    interruption?: Interruption;
    everyPage?: Interruption;
    beforeServing?: (route: string, ledger: LedgerLine[]) => void;
    donorNames?: Map<string, string>;
    legacy?: LegacyRow[];
    holdLegacyRead?: (offset: number) => Promise<void>;
    afterStaffPage?: (firstPage: boolean, ledger: LedgerLine[]) => void;
  } = {},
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
    options.everyPage?.(ledger);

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

  const flatRead = strictReadFetch({
    get donations() {
      return [
        ...(options.legacy ?? []).map((gift) => ({
          ...gift,
          tenant_id: TENANT_A,
          intake_format: "legacy_header",
        })),
        {
          id: giftId("b", 1),
          tenant_id: TENANT_B,
          donor_id: "other-1",
          fund_id: FUND_B,
          amount: 750_000,
          refund_amount: 0,
          currency: "usd",
          status: "completed",
          intake_format: "legacy_header",
          created_at: "2025-06-01T00:00:00.000Z",
        },
      ];
    },
    contribution_adjustments: [
      {
        tenant_id: TENANT_A,
        donation_id: LEGACY_GIFT,
        status: "reversed",
        id: "reversed",
        effective_values: { amountCents: 1 },
        created_at: "2026-05-02T00:00:00.000Z",
      },
      {
        tenant_id: TENANT_B,
        donation_id: LEGACY_GIFT,
        status: "applied",
        id: "other",
        effective_values: { amountCents: 2 },
        created_at: "2026-05-02T00:00:00.000Z",
      },
    ],
    get donors() {
      const ids = new Set([
        ...tenantLines().map((line) => line.donor),
        ...(options.legacy ?? []).map((gift) => gift.donor_id),
      ]);

      return [
        ...Array.from(ids, (id) => ({
          tenant_id: TENANT_A,
          id,
          name: options.donorNames?.get(id) ?? `Giver ${id}`,
          status: "active",
        })),
        { tenant_id: TENANT_B, id: "donor-7", name: "Other donor" },
      ];
    },
    funds: [
      {
        tenant_id: TENANT_A,
        id: FUND_A,
        name: "Field Fund",
        fund_kind: "missionary",
      },
      { tenant_id: TENANT_B, id: FUND_A, name: "Other fund" },
    ],
  });

  const handler: typeof fetch = async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);
    options.beforeServing?.(route, ledger);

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

      const response = answer(rows, staffPageRow);
      options.afterStaffPage?.(given.length === 0, ledger);

      return response;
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

    if (route === "donations") {
      await options.holdLegacyRead?.(Number(searchParams.get("offset") ?? "0"));
    }

    return await flatRead(input, init);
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

async function failureOf(read: Promise<object>): Promise<ApiHttpError> {
  try {
    await read;
  } catch (error) {
    if (error instanceof ApiHttpError) {
      return error;
    }

    throw error;
  }

  throw new Error("The report did not fail");
}

function searchedTotal(
  ledger: LedgerLine[],
  donorNames: Map<string, string>,
  search: string,
) {
  return ledger
    .filter(
      (line) =>
        line.tenant === TENANT_A &&
        (donorNames.get(line.donor) ?? "").includes(search),
    )
    .reduce((sum, line) => sum + line.cents, 0);
}

describe("FR-03 staff money report over posted lines changing while it is read", () => {
  it("uses only this organization's donor label for the searched report", async () => {
    const { client } = ledgerServer(ledgerOf(10));

    const report = await buildAdminCrmReport({
      params: {
        filters: { dateFrom: null, dateTo: null, search: "Giver donor-7" },
        slice: "donors",
      },
      sessionClient: client,
      tenantId: TENANT_A,
      viewerAudience: "finance",
    });

    expect(report.rows.map((row) => row.label)).toEqual(["Giver donor-7"]);
    expect(report.totals.giftCount).toBe(1);
  });

  it("answers 409 with words that tell staff to try again when giving changes on every read", async () => {
    const ledger = ledgerOf(2500);
    let late = 0;

    const { client } = ledgerServer(ledger, {
      everyPage: (lines) => {
        late += 1;
        lines.push({
          tenant: TENANT_A,
          gift: giftId("d", late),
          line: 1,
          date: "2026-12-31",
          fund: FUND_A,
          donor: "late-giver",
          cents: 5000 + late,
        });
      },
    });

    const failure = await failureOf(
      buildAdminCrmReport({
        params: FUNDS_REPORT,
        sessionClient: client,
        tenantId: TENANT_A,
      }),
    );

    const response = toErrorResponse(
      failure,
      "Failed to load CRM report.",
      "req-1",
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Giving changed while this report was read. Try again.",
      requestId: "req-1",
    });
  });

  it("compares the legacy read between passes: a legacy refund answered after a posted refund the same pass missed never gives a complete total the ledger never held", async () => {
    const ledger = ledgerOf(2500);

    const legacy: LegacyRow[] = [
      {
        id: LEGACY_GIFT,
        donor_id: "legacy-giver",
        missionary_id: null,
        fund_id: FUND_A,
        amount: 50_000,
        refund_amount: 0,
        status: "completed",
        currency: "usd",
        is_anonymous: false,
        gift_date: "2025-06-01",
        created_at: "2025-06-01T00:00:00.000Z",
      },
    ];

    const legacyTotal = () =>
      legacy.reduce((sum, row) => sum + row.amount - row.refund_amount, 0);

    const instants = [ledgerTotal(ledger) + legacyTotal()];
    let firstPages = 0;
    let legacyFirstReads = 0;
    let release = () => {};

    const secondPassWrites = new Promise<void>((resolve) => {
      release = resolve;
    });

    const { client } = ledgerServer(ledger, {
      legacy,
      afterStaffPage: (firstPage, lines) => {
        firstPages += firstPage ? 1 : 0;

        if (!firstPage || firstPages !== 2) {
          return;
        }

        refundNewestGift(lines);
        instants.push(ledgerTotal(lines) + legacyTotal());

        const [row] = legacy;

        if (row) {
          row.refund_amount = 400;
        }

        instants.push(ledgerTotal(lines) + legacyTotal());
        release();
      },
      holdLegacyRead: async (offset) => {
        legacyFirstReads += offset === 0 ? 1 : 0;

        if (offset === 0 && legacyFirstReads === 2) {
          await secondPassWrites;
        }
      },
    });

    const report = await buildAdminCrmReport({
      params: FUNDS_REPORT,
      sessionClient: client,
      tenantId: TENANT_A,
    });

    expect(instants, "both refunds landed during the second pass").toHaveLength(
      3,
    );
    expect(report.completeness.complete).toBe(true);
    expect(
      instants,
      "a complete total is one the posted ledger and the legacy gifts held together",
    ).toContain(report.totals.amountCents);
  });

  it.each([
    { pass: 1, read: "pass 1's donor read" },
    {
      pass: 2,
      read: "pass 2's donor read, after both passes read the same posted lines",
    },
  ])(
    "never says complete at a searched total the ledger never held when a donor is renamed into the search after a gift of the search was refunded, at $read",
    async ({ pass }) => {
      const ledger = ledgerOf(2500);

      const donorNames = new Map([
        ["donor-7", "Ada Lovelace"],
        ["donor-8", "Grace Hopper"],
      ]);

      const instants = [searchedTotal(ledger, donorNames, "Ada")];
      let donorReads = 0;
      let fired = false;

      const { client } = ledgerServer(ledger, {
        donorNames,
        beforeServing: (route, lines) => {
          if (route !== "donors") {
            return;
          }

          donorReads += 1;

          if (donorReads !== pass) {
            return;
          }

          fired = true;
          const refunded = lines.find((line) => line.gift === giftId("a", 7));

          if (!refunded) {
            throw new Error("The ledger has no gift of donor-7");
          }

          refunded.cents -= 300;
          instants.push(searchedTotal(lines, donorNames, "Ada"));
          donorNames.set("donor-8", "Ada Byron");
          instants.push(searchedTotal(lines, donorNames, "Ada"));
        },
      });

      const report = await buildAdminCrmReport({
        params: {
          filters: { dateFrom: null, dateTo: null, search: "Ada" },
          slice: "donors",
        },
        sessionClient: client,
        tenantId: TENANT_A,
        viewerAudience: "finance",
      });

      expect(fired, "the refund and the rename landed during the read").toBe(
        true,
      );
      expect(report.completeness.complete).toBe(true);
      expect(
        instants,
        "a complete searched total is one the ledger and the donor names held together",
      ).toContain(report.totals.amountCents);
    },
  );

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
    expect(report.rows.map((row) => row.label)).toEqual(["Field Fund"]);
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
    "the %s loader keeps every line of three-line gifts that straddle every page end",
    async (_reader, load) => {
      const ledger = ledgerOf(700, { linesPerGift: 3 });
      const { client, served } = ledgerServer(ledger);
      const read = linesPerGift(await load(client));

      expect(served.requests, "the read crossed page ends").toBe(3);
      expect({
        gifts: read.size,
        notThree: [...read.values()].filter((count) => count !== 3).length,
      }).toEqual({ gifts: 700, notThree: 0 });
    },
  );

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
