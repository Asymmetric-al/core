import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  projectMetricsMoney,
  readMissionaryGiftHistory,
} from "../../../../packages/api/src/missionaries/metrics";
import { staffGiftReaderRows } from "../../../../packages/api/tests/fixtures/staff-gift-readers";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

type Gift = {
  id: string;
  amount: number;
  currency: string;
  created_at: string;
  missionary_id: string;
  status: string;
  tenant_id: string;
  refund_amount: number;
};

const TENANT = "tenant-1";
const STAFF = { tenantId: TENANT, useStaffReader: true } as const;

/** PostgREST answers at most `max_rows` rows per request (supabase/config.toml). */
const SERVER_MAX_ROWS = 1000;

function giftReader(rows: Gift[], failAfter?: string) {
  const cursors: (string | null)[] = [];

  const reader = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/contribution_adjustments") {
      return Response.json([]);
    }

    const args = await parsePostgrestJsonBody(
      init,
      z.looseObject({ p_after_id: z.string().optional() }),
    );

    if (pathname === "/rest/v1/rpc/posted_gift_effective_lines_for_staff") {
      return Response.json([]);
    }

    const page = staffGiftReaderRows(
      pathname.slice("/rest/v1/rpc/".length),
      args,
      { donations: rows },
      TENANT,
    );

    if (!page) {
      throw new Error(`Unexpected gift history read: ${pathname}`);
    }

    const cursor = args.p_after_id ?? null;
    cursors.push(cursor);

    if (failAfter !== undefined && cursor === failAfter) {
      return Response.json({ message: "page failed" }, { status: 400 });
    }

    return Response.json(page.slice(0, SERVER_MAX_ROWS));
  });

  return { reader, cursors };
}

function gifts(count: number, missionaryId = "m-1"): Gift[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `gift-${missionaryId}-${String(index).padStart(5, "0")}`,
    tenant_id: TENANT,
    amount: 1000 + index,
    refund_amount: 7,
    currency: "USD",
    created_at: `2026-01-${String(1 + Math.floor(index / 100)).padStart(2, "0")}T00:00:00.000Z`,
    missionary_id: missionaryId,
    status: "completed",
  }));
}

describe("missionary metrics gift history", () => {
  it.each([
    { message: 42 },
    { message: "unavailable", code: 123 },
    { status: "403" },
    { response: { status: "403" } },
  ])(
    "rejects malformed error fields from the posted reader %j",
    async (failure) => {
      const rpc = vi
        .fn()
        .mockReturnValueOnce(
          strictTableClient({ donations: [] }).from("donations"),
        )
        .mockReturnValueOnce({ range: vi.fn().mockRejectedValueOnce(failure) });

      const result = await readMissionaryGiftHistory(
        { from: vi.fn(), rpc },
        "m-1",
        "2025-01-01T00:00:00.000Z",
        { useMissionaryReader: true },
      );

      expect(result).toEqual({
        data: null,
        error: { message: "Failed to load posted missionary gifts" },
      });
    },
  );

  it("reads every gift past the server's 1,000-row cap", async () => {
    const mine = gifts(2500);
    const { reader, cursors } = giftReader([...mine, ...gifts(5, "m-2")]);

    const { data, error } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
      STAFF,
    );

    expect(error).toBeNull();
    expect(data?.map((gift) => [gift.id, gift.amount])).toEqual(
      mine.map((gift, index) => [gift.id, 993 + index]),
    );
    expect(cursors).toEqual([
      null,
      "gift-m-1-00999",
      "gift-m-1-01999",
      "gift-m-1-02499",
    ]);
  });

  it("fails the whole read when a later page fails, rather than returning part of it", async () => {
    const { reader } = giftReader(gifts(2500), "gift-m-1-00999");

    const { data, error } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
      STAFF,
    );

    expect(data).toBeNull();
    expect(error).toEqual({ message: "page failed" });
  });

  it("keeps each gift's refund, so settled giving can be counted net", async () => {
    const { reader } = giftReader(gifts(1));

    const { data } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
      STAFF,
    );

    expect(projectMetricsMoney(data ?? []).donations).toMatchObject([
      { amount: 993, status: "completed" },
    ]);
  });
});
