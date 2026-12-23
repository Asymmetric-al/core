import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { StrictTableQuery } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { loadPersonGivingRecord } from "../../../../../packages/api/src/admin/crm/detail/giving-record";

const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";
const DONOR = "donor-1";
const OTHER_DONOR = "donor-2";
const REQUEST_LINE_LIMIT = 8192;

const LOCKED_COLUMN = {
  code: "42501",
  details: null,
  hint: null,
  message: "permission denied for table posted_gifts",
};

type Header = {
  id: string;
  tenant_id: string;
  donor_id: string;
  donation_id: string | null;
  amount: number;
  fee_cover_amount_cents: number;
  posted_at: string;
};

type Line = {
  posted_gift_id: string;
  fund_id: string;
  effective_amount_cents: number;
  recorded_outside_asym: boolean;
};

type World = {
  headers: Header[];
  lines: Line[];
  onLinesRead?: () => void;
  headerFailure?: (read: number) => { code: string; message: string } | null;
};

const linesArgs = z.strictObject({ p_donor_id: z.string() });

const giftId = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const header = (id: string, values: Partial<Header> = {}): Header => ({
  id,
  tenant_id: TENANT,
  donor_id: DONOR,
  donation_id: null,
  amount: 1050,
  fee_cover_amount_cents: 0,
  posted_at: "2026-12-01T10:00:00.000Z",
  ...values,
});

const line = (id: string, values: Partial<Line> = {}): Line => ({
  posted_gift_id: id,
  fund_id: "fund-1",
  effective_amount_cents: 1050,
  recorded_outside_asym: true,
  ...values,
});

function namesDonorId(params: URLSearchParams): boolean {
  return [["select", params.get("select") ?? "*"], ...params].some(
    ([key, value]) =>
      key === "donor_id" ||
      (key !== "id" && /\*|\bdonor_id\b/.test(value ?? "")),
  );
}

async function headerRows(params: URLSearchParams, headers: Header[]) {
  const query = new StrictTableQuery("posted_gifts", headers).select(
    params.get("select") ?? "*",
  );

  for (const [column, term] of params) {
    if (term.startsWith("eq.")) {
      query.eq(column, term.slice(3));
    } else if (term.startsWith("in.(")) {
      query.in(column, term.slice(4, -1).split(","));
    } else if (!["select", "order", "offset", "limit"].includes(column)) {
      throw new Error(`Unexpected header filter ${column}=${term}`);
    }
  }

  const from = Number(params.get("offset") ?? 0);
  const count = Number(params.get("limit") ?? 1000);

  return (await query.range(from, from + count - 1)).data;
}

function staffSession(world: World) {
  const headerReads: URLSearchParams[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const from = Number(url.searchParams.get("offset") ?? 0);
    const count = Number(url.searchParams.get("limit") ?? 1000);

    if (url.pathname === "/rest/v1/rpc/staff_donor_legacy_gifts") {
      return Response.json([]);
    }

    if (url.pathname === "/rest/v1/rpc/posted_gift_effective_lines_for_staff") {
      const { p_donor_id: donor } = await parsePostgrestJsonBody(
        init,
        linesArgs,
      );

      world.onLinesRead?.();

      return Response.json(
        (donor === DONOR ? world.lines : [])
          .slice(from, from + count)
          .map((row) => ({
            ...row,
            tenant_id: TENANT,
            missionary_id: null,
            legal_entity_id: "entity-1",
            donor_id: donor,
            gift_date: "2026-12-01",
            currency: "usd",
          })),
      );
    }

    if (url.pathname !== "/rest/v1/posted_gifts") {
      throw new Error(`Unexpected request ${url.pathname}`);
    }

    headerReads.push(url.searchParams);

    if (namesDonorId(url.searchParams)) {
      return Response.json(LOCKED_COLUMN, { status: 403 });
    }

    if (`${url.pathname}${url.search}`.length > REQUEST_LINE_LIMIT) {
      return Response.json({ message: "URI Too Long" }, { status: 414 });
    }

    const failure = world.headerFailure?.(headerReads.length);

    return failure
      ? Response.json(failure, { status: 500 })
      : Response.json(await headerRows(url.searchParams, world.headers));
  });

  return {
    headerReads,
    load: async () => await loadPersonGivingRecord(client, TENANT, DONOR),
  };
}

const idsOf = (params: URLSearchParams) =>
  (params.get("id") ?? "").slice("in.(".length, -1).split(",");

describe("the posted gift headers of a person's giving record (AL-2671)", () => {
  it("come by gift id, so a session that may not read posted_gifts.donor_id gets imported, voided, fee-covered and split gifts", async () => {
    const session = staffSession({
      headers: [
        header("gift-online", {
          donation_id: "donation-1",
          amount: 10_300,
          fee_cover_amount_cents: 300,
          posted_at: "2026-12-04T10:00:00.000Z",
        }),
        header("gift-imported", { amount: 2050 }),
        header("gift-voided", { amount: 4475 }),
        header("gift-of-someone-else", {
          donor_id: OTHER_DONOR,
          amount: 9999,
        }),
      ],
      lines: [
        line("gift-online", {
          effective_amount_cents: 6015,
          recorded_outside_asym: false,
        }),
        line("gift-online", {
          fund_id: "fund-2",
          effective_amount_cents: 3985,
          recorded_outside_asym: false,
        }),
        line("gift-imported", { effective_amount_cents: 2050 }),
        line("gift-voided", { effective_amount_cents: 0 }),
      ],
    });

    const { postedGifts, legacyGifts } = await session.load();

    expect(
      postedGifts.map(({ lines, ...gift }) => ({
        ...gift,
        lineCents: lines.map((row) => row.effective_amount_cents),
      })),
    ).toEqual([
      {
        id: "gift-online",
        donationId: "donation-1",
        giftDate: "2026-12-01",
        currency: "usd",
        currentCents: 10_000,
        postedCents: 10_000,
        postedAt: "2026-12-04T10:00:00.000Z",
        recordedOutsideAsym: false,
        lineCents: [6015, 3985],
      },
      {
        id: "gift-imported",
        donationId: null,
        giftDate: "2026-12-01",
        currency: "usd",
        currentCents: 2050,
        postedCents: 2050,
        postedAt: "2026-12-01T10:00:00.000Z",
        recordedOutsideAsym: true,
        lineCents: [2050],
      },
      {
        id: "gift-voided",
        donationId: null,
        giftDate: "2026-12-01",
        currency: "usd",
        currentCents: 0,
        postedCents: 4475,
        postedAt: "2026-12-01T10:00:00.000Z",
        recordedOutsideAsym: true,
        lineCents: [0],
      },
    ]);
    expect(legacyGifts).toEqual([]);
  });

  it("are not read at all for a person without posted gifts", async () => {
    const session = staffSession({
      headers: [header("gift-of-someone-else", { donor_id: OTHER_DONOR })],
      lines: [],
    });

    await expect(session.load()).resolves.toEqual({
      postedGifts: [],
      legacyGifts: [],
    });
    expect(session.headerReads).toHaveLength(0);
  });

  it("stay within the request line limit for a person with many gifts, each gift asked for once", async () => {
    const ids = Array.from({ length: 1320 }, (_, index) => giftId(index + 1));

    const session = staffSession({
      headers: ids.map((id, index) => header(id, { amount: 1001 + index })),
      lines: ids.flatMap((id) => [line(id), line(id, { fund_id: "fund-2" })]),
    });

    const { postedGifts } = await session.load();

    expect(postedGifts.map((gift) => [gift.id, gift.postedCents])).toEqual(
      ids.map((id, index) => [id, 1001 + index]),
    );
    expect(postedGifts.every((gift) => gift.lines.length === 2)).toBe(true);
    expect(session.headerReads.flatMap(idsOf)).toEqual(ids);
    expect(session.headerReads).toHaveLength(9);
  });

  it("come from the selected organization only: a gift of another one fails the record instead of filling it", async () => {
    const session = staffSession({
      headers: [
        header("gift-here"),
        header("gift-elsewhere", { tenant_id: OTHER_TENANT, amount: 7777 }),
      ],
      lines: [line("gift-here"), line("gift-elsewhere")],
    });

    await expect(session.load()).rejects.toMatchObject({
      status: 500,
      message: "A posted gift line came back without its gift.",
    });
    expect(
      session.headerReads.map((params) => params.get("tenant_id")),
    ).toEqual([`eq.${TENANT}`]);
  });

  it("are read after the lines, so a gift that posts during the request needs no second read", async () => {
    const headers: Header[] = [];

    const session = staffSession({
      headers,
      lines: [line("gift-raced", { effective_amount_cents: 6505 })],
      onLinesRead: () => {
        headers.push(header("gift-raced", { amount: 6505 }));
      },
    });

    const { postedGifts } = await session.load();

    expect(postedGifts).toMatchObject([
      { id: "gift-raced", currentCents: 6505, postedCents: 6505 },
    ]);
    expect(session.headerReads).toHaveLength(1);
  });

  it("fail the record when any of their reads fails", async () => {
    const ids = Array.from({ length: 320 }, (_, index) => giftId(index + 1));

    const session = staffSession({
      headers: ids.map((id) => header(id)),
      lines: ids.map((id) => line(id)),
      headerFailure: (read) =>
        read === 2 ? { code: "57014", message: "statement timeout" } : null,
    });

    await expect(session.load()).rejects.toMatchObject({
      status: 500,
      cause: { code: "57014" },
    });
  });
});
