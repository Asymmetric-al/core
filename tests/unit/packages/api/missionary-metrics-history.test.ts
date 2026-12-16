import { describe, expect, it, vi } from "vitest";

import { readMissionaryGiftHistory } from "../../../../packages/api/src/missionaries/metrics";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

type Row = Record<string, unknown>;

/** PostgREST answers at most `max_rows` rows per request (supabase/config.toml). */
const SERVER_MAX_ROWS = 1000;

function jsonAt(row: Row, column: string): unknown {
  const [head, ...path] = column.split(/->>?/);
  let value: unknown = row[head!];

  for (const key of path) {
    value =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)[key]
        : undefined;
  }

  return value;
}

function containsAll(haystack: unknown, needle: unknown): boolean {
  if (Array.isArray(needle)) {
    return (
      Array.isArray(haystack) &&
      needle.every((want) => haystack.some((have) => containsAll(have, want)))
    );
  }

  if (needle && typeof needle === "object") {
    return (
      !!haystack &&
      typeof haystack === "object" &&
      Object.entries(needle).every(([key, want]) =>
        containsAll((haystack as Record<string, unknown>)[key], want),
      )
    );
  }

  return haystack === needle;
}

/** A donations query that filters, orders and pages like PostgREST. */
function donationsTable(rows: Row[], failAtFrom?: number) {
  const calls: { from: number; to: number }[] = [];
  const selected: string[] = [];

  const reader = {
    from() {
      const filters: ((row: Row) => boolean)[] = [];
      const orders: string[] = [];
      let window: { from: number; to: number } | null = null;

      const query = {
        select(columns: string) {
          selected.push(columns);

          return query;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => jsonAt(row, column) === value);

          return query;
        },
        contains(column: string, value: unknown) {
          const needle = typeof value === "string" ? JSON.parse(value) : value;
          filters.push((row) => containsAll(jsonAt(row, column), needle));

          return query;
        },
        neq(column: string, value: unknown) {
          filters.push((row) => row[column] !== value);

          return query;
        },
        gte(column: string, value: string) {
          filters.push((row) => String(row[column]) >= value);

          return query;
        },
        in(column: string, values: unknown[]) {
          filters.push((row) => values.includes(row[column]));

          return query;
        },
        order(column: string) {
          orders.push(column);

          return query;
        },
        range(from: number, to: number) {
          window = { from, to };
          calls.push(window);

          return query;
        },
        then(resolve: (value: unknown) => unknown) {
          if (window && failAtFrom !== undefined && window.from >= failAtFrom) {
            return Promise.resolve({
              data: null,
              error: { message: "page failed" },
            }).then(resolve);
          }

          let result = rows.filter((row) => filters.every((f) => f(row)));
          result = [...result].sort((left, right) => {
            for (const column of orders) {
              const compared = String(left[column]).localeCompare(
                String(right[column]),
              );

              if (compared !== 0) {
                return compared;
              }
            }

            return 0;
          });

          if (window) {
            result = result.slice(window.from, window.to + 1);
          }

          return Promise.resolve({
            data: result.slice(0, SERVER_MAX_ROWS),
            error: null,
          }).then(resolve);
        },
      };

      return query;
    },
  };

  return { reader: reader as never, calls, selected };
}

function gifts(count: number, missionaryId = "m-1"): Row[] {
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
    const { reader } = donationsTable([...gifts(2500), ...gifts(5, "m-2")]);

    const { data, error } = await readMissionaryGiftHistory(
      reader,
      "m-1",
      "2025-01-01T00:00:00.000Z",
    );

    expect(error).toBeNull();
    expect(data).toHaveLength(2500);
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
