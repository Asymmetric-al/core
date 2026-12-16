import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import { z } from "zod";

const staff = { ...administrator, staffRole: "development" } as const;
const OWN = staff.tenantId;
const OTHER = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const gift = (n: number) =>
  `da000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const staged = (n: number) =>
  `5a000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const FOREIGN_GIFT = "f0000000-0000-4000-8000-000000000001";
const FOREIGN_STAGED = "f5000000-0000-4000-8000-000000000001";
const NOWHERE_GIFT = "e0000000-0000-4000-8000-000000000001";
const NOWHERE_STAGED = "e5000000-0000-4000-8000-000000000001";
const TOKEN = "70000000-0000-4000-8000-000000000001";

type Write = { table: string; rows: unknown };

function fixture(ownCount: number) {
  const reads = strictTableClient({
    donations: [
      ...Array.from({ length: ownCount }, (_, i) => ({
        id: gift(i + 1),
        tenant_id: OWN,
      })),
      { id: FOREIGN_GIFT, tenant_id: OTHER },
    ],
    staged_gifts: [
      ...Array.from({ length: ownCount }, (_, i) => ({
        id: staged(i + 1),
        tenant_id: OWN,
        donation_id: gift(i + 1),
      })),
      { id: FOREIGN_STAGED, tenant_id: OTHER, donation_id: FOREIGN_GIFT },
    ],
    contribution_operation_batches: [],
    contribution_operation_batch_items: [],
  });

  const writes: Write[] = [];

  const auth = callerFetch(staff, async (url) => {
    throw new Error(`Unexpected session call ${url.pathname}`);
  });

  const supabaseAdmin = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
      throw new Error("Unexpected batch host");
    }

    if (request.headers.get("authorization") !== "Bearer offline-admin") {
      return await auth(request);
    }

    if (!url.pathname.startsWith("/rest/v1/")) {
      throw new Error("Unexpected admin endpoint");
    }

    const table = url.pathname.slice("/rest/v1/".length);

    if (request.method === "GET") {
      const query = reads
        .from(table)
        .select(z.string().parse(url.searchParams.get("select")));

      for (const [column, value] of url.searchParams) {
        if (column === "select") {
          continue;
        }

        if (value.startsWith("eq.")) {
          query.eq(column, value.slice(3));
        } else if (value.startsWith("in.(") && value.endsWith(")")) {
          query.in(column, value.slice(4, -1).split(","));
        } else {
          throw new Error(`Unexpected selection filter ${column}`);
        }
      }

      const { data, error } = await query;

      if (error) {
        throw new Error(error.message);
      }

      return Response.json(data);
    }

    if (
      (request.method === "POST" || request.method === "PATCH") &&
      [
        "contribution_operation_batches",
        "contribution_operation_batch_items",
      ].includes(table)
    ) {
      writes.push({ table, rows: await request.json() });

      if (
        request.method === "POST" &&
        table === "contribution_operation_batches" &&
        url.searchParams.has("select")
      ) {
        return Response.json({ id: TOKEN });
      }

      return Response.json(
        { message: "fixture stops after the first write" },
        { status: 400 },
      );
    }

    throw new Error(`Unexpected batch write ${table}`);
  });

  return { reads, writes, supabaseAdmin };
}

async function post(
  supabaseAdmin: ReturnType<typeof fixture>["supabaseAdmin"],
  records: { id: string; stagedGiftId?: string | null }[],
  confirmationToken = TOKEN,
) {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
  vi.stubGlobal("fetch", supabaseAdmin);
  vi.spyOn(crypto, "randomUUID").mockReturnValue(
    "11111111-aaaa-4000-8000-000000000001",
  );

  const { POST } =
    await import("../../../../../packages/api/src/admin/contribution-batches/route");

  const request = new NextRequest(
    "https://admin.example.test/api/admin/contribution-batches",
    {
      method: "POST",
      headers: { ...callerHeaders(staff), "content-type": "application/json" },
      body: JSON.stringify({
        actionType: "resend_receipt",
        confirmationToken,
        records: records.map((record) => ({ payload: {}, ...record })),
      }),
    },
  );

  const response = await POST(request);
  expect(
    supabaseAdmin.mock.settledResults.filter(
      (result) => result.type === "rejected",
    ),
  ).toEqual([]);

  return {
    status: response.status,
    body: z
      .looseObject({ error: z.string().nullish() })
      .parse(await response.json()),
  };
}

const ownRecords = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: gift(i + 1),
    stagedGiftId: staged(i + 1),
  }));

describe("AL-2671: a bulk contribution action names only the caller's organization's gifts", () => {
  describe.each([
    ["background", 11],
    ["immediate", 3],
  ] as const)("%s mode (%s records)", (mode, size) => {
    it("refuses another organization's donation exactly as it refuses a donation that exists nowhere, and writes nothing in either case", async () => {
      const foreign = fixture(size);
      const nowhere = fixture(size);

      const withForeign = [
        ...ownRecords(size - 1),
        { id: FOREIGN_GIFT, stagedGiftId: staged(size) },
      ];

      const withNowhere = [
        ...ownRecords(size - 1),
        { id: NOWHERE_GIFT, stagedGiftId: staged(size) },
      ];

      const a = await post(foreign.supabaseAdmin, withForeign);
      const b = await post(nowhere.supabaseAdmin, withNowhere);

      expect(a.status, "a foreign donation is a stale selection").toBe(400);
      expect(b, "the two answers are indistinguishable").toEqual(a);
      expect(a.body.error).toBe(
        "Some selected contributions could not be found. Refresh the gifts and select again.",
      );
      expect(foreign.writes, "no batch, item or task row").toEqual([]);
      expect(nowhere.writes, "no batch, item or task row").toEqual([]);
      expect(foreign.reads.calls).toContain("from:donations");
      expect(
        foreign.reads.calls,
        "the same reads of the same tables, in the same order",
      ).toEqual(nowhere.reads.calls);
    }, 30_000);

    it("refuses another organization's staged gift exactly as it refuses a staged gift that exists nowhere, and writes nothing in either case", async () => {
      const foreign = fixture(size);
      const nowhere = fixture(size);

      const withForeign = [
        ...ownRecords(size - 1),
        { id: gift(size), stagedGiftId: FOREIGN_STAGED },
      ];

      const withNowhere = [
        ...ownRecords(size - 1),
        { id: gift(size), stagedGiftId: NOWHERE_STAGED },
      ];

      const a = await post(foreign.supabaseAdmin, withForeign);
      const b = await post(nowhere.supabaseAdmin, withNowhere);

      expect(a.status).toBe(400);
      expect(b).toEqual(a);
      expect(foreign.writes).toEqual([]);
      expect(nowhere.writes).toEqual([]);
      expect(foreign.reads.calls).toContain("from:staged_gifts");
      expect(
        foreign.reads.calls,
        "the same reads of the same tables, in the same order",
      ).toEqual(nowhere.reads.calls);
    }, 30_000);

    it("refuses two of the caller's own donations named with each other's staged gifts exactly as it refuses a staged gift that exists nowhere, and writes nothing", async () => {
      const swapped = fixture(size);
      const nowhere = fixture(size);

      const withSwapped = [
        ...ownRecords(size - 2),
        { id: gift(size - 1), stagedGiftId: staged(size) },
        { id: gift(size), stagedGiftId: staged(size - 1) },
      ];

      const withNowhere = [
        ...ownRecords(size - 1),
        { id: gift(size), stagedGiftId: NOWHERE_STAGED },
      ];

      const a = await post(swapped.supabaseAdmin, withSwapped);
      const b = await post(nowhere.supabaseAdmin, withNowhere);

      expect(a.status, "a staged gift of another donation").toBe(400);
      expect(a).toEqual(b);
      expect(swapped.writes, "no batch, item or task row").toEqual([]);
      expect(nowhere.writes).toEqual([]);
      expect(swapped.reads.calls).toContain("from:staged_gifts");
      expect(
        swapped.reads.calls,
        "the same reads of the same tables, in the same order",
      ).toEqual(nowhere.reads.calls);
    }, 30_000);

    it("lets a selection of the caller's own gifts through to its first write, naming those gifts", async () => {
      const own = fixture(size);

      const records = [
        ...ownRecords(size - 1),
        { id: gift(size).toUpperCase(), stagedGiftId: null },
      ];

      await post(own.supabaseAdmin, records);

      expect(own.writes[0]?.table).toBe("contribution_operation_batches");
      expect(
        z.looseObject({ tenant_id: z.string() }).parse(own.writes[0]?.rows)
          .tenant_id,
        "the batch row is stamped with the caller's tenant",
      ).toBe(OWN);

      const items = own.writes
        .slice(1, 2)
        .filter(
          (write) => write.table === "contribution_operation_batch_items",
        );

      expect(items).toHaveLength(mode === "background" ? 1 : 0);

      for (const item of items) {
        expect(
          z
            .array(z.looseObject({ donation_id: z.string() }))
            .parse(item.rows)
            .map((row) => row.donation_id),
        ).toEqual(records.map((record) => record.id.toLowerCase()));
      }
    }, 30_000);

    it("treats two spellings of one id as one id: refused as the same id sent twice, writing nothing", async () => {
      const spelled = fixture(size);
      const repeated = fixture(size);
      const records = ownRecords(size - 1);
      const last = { id: gift(size), stagedGiftId: staged(size) };

      const a = await post(spelled.supabaseAdmin, [
        ...records,
        last,
        { ...last, id: last.id.toUpperCase() },
      ]);

      const b = await post(repeated.supabaseAdmin, [...records, last, last]);

      expect(a.status, "the upper-case spelling is the same donation").toBe(
        400,
      );
      expect(a).toEqual(b);
      expect(spelled.writes, "no batch, item or task row").toEqual([]);
      expect(repeated.writes).toEqual([]);
    }, 30_000);
  });

  it("refuses a foreign donation in an immediate batch that has no confirmation id, before any follow-up task names it", async () => {
    const foreign = fixture(3);

    const result = await post(
      foreign.supabaseAdmin,
      [...ownRecords(2), { id: FOREIGN_GIFT, stagedGiftId: staged(3) }],
      "confirm-without-batch-id",
    );

    expect(result.status).toBe(400);
    expect(foreign.writes).toEqual([]);
  }, 30_000);

  it("reads each id kind in a fixed handful of tenant-scoped queries for the largest selection, not one query per record", async () => {
    const own = fixture(1000);

    const result = await post(own.supabaseAdmin, [
      ...ownRecords(999),
      { id: gift(1000), stagedGiftId: FOREIGN_STAGED },
    ]);

    expect(result.status).toBe(400);

    const reads = (table: string) =>
      own.reads.calls.filter((call) => call === `from:${table}`).length;

    expect(reads("donations")).toBeGreaterThan(0);
    expect(reads("donations")).toBeLessThanOrEqual(10);
    expect(reads("staged_gifts")).toBeGreaterThan(0);
    expect(reads("staged_gifts")).toBeLessThanOrEqual(10);
    expect(own.writes).toEqual([]);
  }, 30_000);
});
