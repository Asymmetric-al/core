import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import { readMissionaryGiftHistory } from "../../../../packages/api/src/missionaries/metrics";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

type Gift = {
  id: string;
  amount: number;
  currency: string;
  created_at: string;
  missionary_id: string;
  status: string;
  tenant_id?: string;
  intake_format?: string;
};

/** PostgREST answers at most `max_rows` rows per request (supabase/config.toml). */
const SERVER_MAX_ROWS = 1000;

/** A donations query that filters, orders and pages like PostgREST. */
function donationsTable(rows: Gift[], failAtFrom?: number) {
  const calls: { from: number; to: number }[] = [];
  const selected: string[] = [];

  const reader = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (
      pathname === "/rest/v1/contribution_adjustments" ||
      pathname === "/rest/v1/missionaries"
    ) {
      return Response.json([]);
    }

    if (pathname !== "/rest/v1/donations") {
      throw new Error(`Unexpected gift history read: ${pathname}`);
    }

    const from = Number(searchParams.get("offset"));
    const limit = Number(searchParams.get("limit") ?? SERVER_MAX_ROWS);
    const to = from + limit - 1;
    calls.push({ from, to });

    if (failAtFrom !== undefined && from >= failAtFrom) {
      return Response.json({ message: "page failed" }, { status: 400 });
    }

    let result = [...rows];

    for (const [column, value] of searchParams) {
      if (column === "select") {
        selected.push(value);
      } else if (column === "missionary_id" || column === "tenant_id") {
        result = result.filter((row) => `eq.${row[column]}` === value);
      } else if (column === "intake_format") {
        result = result.filter((row) => `neq.${row.intake_format}` !== value);
      } else if (column === "created_at") {
        result = result.filter(
          (row) => row.created_at >= value.slice("gte.".length),
        );
      } else if (column === "id") {
        const ids = value.slice("in.(".length, -1).split(",");
        result = result.filter((row) => ids.includes(row.id));
      } else if (
        column !== "order" &&
        column !== "offset" &&
        column !== "limit"
      ) {
        throw new Error(`Unexpected donation filter: ${column}`);
      }
    }

    const order = searchParams.get("order")?.split(",") ?? [];
    result.sort((left, right) => {
      for (const term of order) {
        const column = term.split(".")[0];

        if (column !== "id" && column !== "created_at") {
          throw new Error(`Unexpected donation order: ${term}`);
        }

        const compared = left[column].localeCompare(right[column]);

        if (compared !== 0) {
          return term.endsWith(".desc") ? -compared : compared;
        }
      }

      return 0;
    });

    return Response.json(
      result.slice(from, from + Math.min(limit, SERVER_MAX_ROWS)),
    );
  });

  return { reader, calls, selected };
}

type FailingGiftPage = {
  order: () => FailingGiftPage;
  limit: () => Promise<never>;
};

function failingGiftPage(failure: unknown): FailingGiftPage {
  const page: FailingGiftPage = {
    order: () => page,
    limit: vi.fn<() => Promise<never>>().mockRejectedValueOnce(failure),
  };

  return page;
}

function gifts(count: number, missionaryId = "m-1"): Gift[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `gift-${String(index).padStart(5, "0")}`,
    amount: 1000,
    currency: "USD",
    created_at: `2026-0${1 + (index % 9)}-15T00:00:00.000Z`,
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
        .mockReturnValueOnce(failingGiftPage(failure));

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
    const { reader, calls } = donationsTable([
      ...gifts(2500),
      ...gifts(5, "m-2"),
    ]);

    const { data, error } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
    );

    expect(error).toBeNull();
    expect(data).toHaveLength(2500);
    expect(calls.map((page) => page.from)).toEqual([0, 1000, 2000, 2500]);
    expect(new Set(data?.map((gift) => gift.id)).size).toBe(2500);
  });

  it("fails the whole read when a later page fails, rather than returning part of it", async () => {
    const { reader } = donationsTable(gifts(2500), 1000);

    const { data, error } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
    );

    expect(data).toBeNull();
    expect(error).toEqual({ message: "page failed" });
  });

  it("reads each gift's refund, so settled giving can be counted net", async () => {
    const { reader, selected } = donationsTable(gifts(1));

    await readMissionaryGiftHistory(reader, "m-1", "2025-01-01T00:00:00.000Z");

    expect(selected[0]?.split(",").map((column) => column.trim())).toContain(
      "refund_amount",
    );
  });
});
