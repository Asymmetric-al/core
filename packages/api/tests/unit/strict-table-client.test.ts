import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  StrictTableQuery,
  strictTableClient,
} from "../fixtures/strict-table-client";

const idRowsSchema = z.array(z.object({ id: z.string() }));

const gifts = [
  { id: "g1", tenant_id: "tenant-b", amount: 9, gift_date: null },
  { id: "g2", tenant_id: "tenant-a", amount: 10, gift_date: "2026-01-02" },
  { id: "g3", tenant_id: "tenant-a", amount: 9, gift_date: null },
  { id: "g4", tenant_id: "tenant-a", amount: 100, gift_date: "2026-01-01" },
];

describe("strict table fake", () => {
  it("reads current rows and filters only when the query is awaited", async () => {
    const rows = [{ id: "other", tenant_id: "tenant-b" }];
    const query = strictTableClient({ gifts: rows }).from("gifts").select("id");

    await Promise.resolve();
    rows.push({ id: "mine", tenant_id: "tenant-a" });

    await expect(query.eq("tenant_id", "tenant-a").single()).resolves.toEqual({
      data: { id: "mine" },
      error: null,
    });
  });

  it("does not treat a caller's exception as a failed query", async () => {
    const query = strictTableClient({ gifts }).from("gifts");

    // oxlint-disable-next-line promise/prefer-catch -- The second callback must not intercept the first callback's exception AL-2728
    const result = query.then(
      () => {
        throw new Error("consumer failed");
      },
      () => "query failed",
    );

    await expect(result).rejects.toThrow("consumer failed");
  });

  it("evaluates a reused query with its latest filters", async () => {
    const query = strictTableClient({ gifts }).from("gifts").select("id");

    await expect(query.eq("tenant_id", "tenant-a")).resolves.toEqual({
      data: [{ id: "g2" }, { id: "g3" }, { id: "g4" }],
      error: null,
    });
    await expect(query.eq("id", "g3").maybeSingle()).resolves.toEqual({
      data: { id: "g3" },
      error: null,
    });
  });

  it("refuses a table the test did not seed", () => {
    expect(() => strictTableClient({ gifts }).from("donations")).toThrow(
      'strict table fake: unknown table "donations"',
    );
  });

  it("refuses an embed, alias or cast in select, and select options other than an exact count (with optional head)", () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(() => from().select("id, fund:funds(id, name)")).toThrow(
      'select "fund:funds(id, name)" on "gifts" is not modelled',
    );
    expect(() => from().select("id, amount::text")).toThrow(
      'select "amount::text" on "gifts" is not modelled',
    );
    expect(() => from().select("id", { head: true })).toThrow(
      'select(…, {"head":true}) on "gifts" is not modelled',
    );
    expect(() => from().select("id", { count: "planned" })).toThrow(
      'select(…, {"count":"planned"}) on "gifts" is not modelled',
    );
    expect(() =>
      from().select("id", { count: "exact", head: true, extra: true }),
    ).toThrow(
      'select(…, {"count":"exact","head":true,"extra":true}) on "gifts" is not modelled',
    );
  });

  it("answers an exact count of the rows its filters keep, before its limit, as PostgREST does", async () => {
    await expect(
      strictTableClient({ gifts })
        .from("gifts")
        .select("id", { count: "exact" })
        .eq("tenant_id", "tenant-a")
        .order("amount", { ascending: false })
        .limit(1),
    ).resolves.toEqual({ data: [{ id: "g4" }], error: null, count: 3 });
  });

  it("answers a head-only exact count with null data after applying filters", async () => {
    await expect(
      strictTableClient({ gifts })
        .from("gifts")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", "tenant-a")
        .in("amount", [9, 10, 100])
        .limit(1),
    ).resolves.toEqual({ data: null, error: null, count: 3 });

    await expect(
      strictTableClient({ gifts })
        .from("gifts")
        .select("id", { head: true, count: "exact" })
        .eq("tenant_id", "tenant-b"),
    ).resolves.toEqual({ data: null, error: null, count: 1 });
  });

  it("refuses a dotted column, which reaches an embedded resource, or a JSON path in a filter or an order", () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(() => from().select("id").eq("post.tenant_id", "tenant-a")).toThrow(
      'eq("post.tenant_id") on "gifts" is not modelled',
    );
    expect(() => from().select("id").order("funds.name")).toThrow(
      'order("funds.name") on "gifts" is not modelled',
    );
    expect(() => from().select("id").neq("meta->>source", "stripe")).toThrow(
      'neq("meta->>source") on "gifts" is not modelled',
    );
  });

  it("refuses null compared by eq, neq or in, and is with anything but null, true or false", () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(() => from().select("id").eq("gift_date", null)).toThrow(
      'eq("gift_date", null) on "gifts" is not modelled',
    );
    expect(() => from().select("id").neq("gift_date", null)).toThrow(
      'neq("gift_date", null) on "gifts" is not modelled',
    );
    expect(() => from().select("id").in("gift_date", ["x", null])).toThrow(
      'in("gift_date", ["x",null]) on "gifts" is not modelled',
    );
    expect(() => from().select("id").is("gift_date", "x")).toThrow(
      'is("gift_date", "x") on "gifts" is not modelled',
    );
  });

  it("never matches a NULL cell with neq, as SQL does", async () => {
    const notNewYear = await strictTableClient({ gifts })
      .from("gifts")
      .select("id")
      .neq("gift_date", "2026-01-01");

    expect(notNewYear.data).toEqual([{ id: "g2" }]);
  });

  it("compares numbers and dates with gt, gte, lt and lte, and never matches a NULL cell", async () => {
    const ids = async (query: PromiseLike<{ data: unknown }>) =>
      idRowsSchema.parse((await query).data).map((row) => row.id);

    const from = () => strictTableClient({ gifts }).from("gifts").select("id");
    await expect(ids(from().gte("amount", 10))).resolves.toEqual(["g2", "g4"]);
    await expect(ids(from().gt("amount", 10))).resolves.toEqual(["g4"]);
    await expect(ids(from().lt("amount", 10))).resolves.toEqual(["g1", "g3"]);
    await expect(ids(from().lte("amount", 10))).resolves.toEqual([
      "g1",
      "g2",
      "g3",
    ]);
    await expect(ids(from().gte("gift_date", "2026-01-02"))).resolves.toEqual([
      "g2",
    ]);
    await expect(ids(from().lt("gift_date", "2026-01-02"))).resolves.toEqual([
      "g4",
    ]);
  });

  it.each(["2024-02-30", "2026-02-29T23:00:00-07:00"])(
    "refuses the impossible calendar date %s instead of rolling it into March",
    (date) => {
      expect(() =>
        strictTableClient({ gifts }).from("gifts").gt("gift_date", date),
      ).toThrow("is not modelled");
      expect(() =>
        strictTableClient({ gifts })
          .from("gifts")
          .gt("gift_date", "2024-02-29"),
      ).not.toThrow();
    },
  );

  it("keeps distinct microseconds on opposite sides of an exclusive bound", async () => {
    const stamps = [
      { id: "before", at: "2026-01-01T23:00:00.000001-01:00" },
      { id: "equal", at: "2026-01-02T00:00:00.000002Z" },
      { id: "after", at: "2026-01-02T00:00:00.000003Z" },
    ];

    const result = await strictTableClient({ stamps })
      .from("stamps")
      .select("id")
      .gt("at", "2026-01-02T00:00:00.000002Z");

    expect(result.data).toEqual([{ id: "after" }]);
  });

  it("compares a string bound on a numeric column as a number instead of refusing it", async () => {
    const result = await strictTableClient({ gifts })
      .from("gifts")
      .select("id")
      .gt("amount", "9");

    expect(result.data).toEqual([{ id: "g2" }, { id: "g4" }]);
  });

  it("compares instants by the moment they name, whatever their offset", async () => {
    const stamps = [
      { id: "s1", at: "2026-01-01T23:30:00-02:00" },
      { id: "s2", at: "2026-01-02T00:00:00.000Z" },
    ];

    const later = await strictTableClient({ stamps })
      .from("stamps")
      .select("id")
      .gte("at", "2026-01-02T01:00:00+00:00");

    expect(later.data).toEqual([{ id: "s1" }]);
  });

  it("pages rows after a UUID in Postgres's byte order, and refuses a text id beside it", async () => {
    const rows = [
      "00000000-0000-4000-8000-0000000000a0",
      "f0000000-0000-4000-8000-000000000000",
      "00000000-0000-4000-8000-000000000009",
    ].map((id) => ({ id }));

    const after = (seeded: { id: string }[]) =>
      strictTableClient({ seeded })
        .from("seeded")
        .select("id")
        .order("id")
        .gt("id", "00000000-0000-4000-8000-000000000009");

    await expect(after(rows)).resolves.toEqual({
      data: [rows[0], rows[1]],
      error: null,
    });
    await expect(Promise.resolve(after([{ id: "g1" }]))).rejects.toThrow(
      'gt("id", "00000000-0000-4000-8000-000000000009") on "seeded" is not modelled',
    );
  });

  it("refuses a range filter on null, text or a time without an offset, and a cell of another kind than its bound", async () => {
    const from = () => strictTableClient({ gifts }).from("gifts").select("id");
    expect(() => from().gte("amount", null)).toThrow(
      'gte("amount", null) on "gifts" is not modelled',
    );
    expect(() => from().gt("id", "g2")).toThrow(
      'gt("id", "g2") on "gifts" is not modelled',
    );
    expect(() => from().lt("gift_date", "2026-01-02T10:00:00")).toThrow(
      'lt("gift_date", "2026-01-02T10:00:00") on "gifts" is not modelled',
    );
    await expect(
      Promise.resolve(from().lte("gift_date", "2026-01-02T00:00:00Z")),
    ).rejects.toThrow(
      'lte("gift_date", "2026-01-02T00:00:00Z") on "gifts" is not modelled',
    );
    await expect(
      Promise.resolve(from().gte("amount", "2026-01-02")),
    ).rejects.toThrow('gte("amount", "2026-01-02") on "gifts" is not modelled');
  });

  it("orders by every key in turn, numbers as numbers and nulls as Postgres does, then returns the selected columns", async () => {
    const ascending = await strictTableClient({ gifts })
      .from("gifts")
      .select("id")
      .order("tenant_id")
      .order("amount");

    expect(ascending.data).toEqual(
      ["g3", "g2", "g4", "g1"].map((id) => ({ id })),
    );

    const latestFirst = await strictTableClient({ gifts })
      .from("gifts")
      .select("*")
      .order("gift_date", { ascending: false })
      .order("id");

    expect(latestFirst.data).toEqual([gifts[0], gifts[2], gifts[1], gifts[3]]);
  });

  it("returns a single row with only its selected columns, an unseeded one as null", async () => {
    await expect(
      strictTableClient({ gifts })
        .from("gifts")
        .select("id, amount, refunded_at")
        .eq("id", "g2")
        .single(),
    ).resolves.toEqual({
      data: { id: "g2", amount: 10, refunded_at: null },
      error: null,
    });
  });

  it("answers single and maybeSingle as PostgREST does, and a seeded failure as an error", async () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    await expect(
      from().select("id").eq("id", "g9").maybeSingle(),
    ).resolves.toEqual({
      data: null,
      error: null,
    });

    for (const query of [
      from().select("id").eq("tenant_id", "tenant-a").maybeSingle(),
      from().select("id").eq("id", "g9").single(),
    ]) {
      await expect(query).resolves.toMatchObject({
        data: null,
        error: { code: "PGRST116" },
      });
    }

    await expect(
      strictTableClient({}, { failures: { gifts: { message: "down" } } })
        .from("gifts")
        .select("id"),
    ).resolves.toEqual({ data: null, error: { message: "down" } });
  });

  it("refuses to sort a function's rows by a column neither selected nor filtered, and sorts a table's", async () => {
    const call = () =>
      new StrictTableQuery("own_gifts", gifts, { functionCall: true });

    await expect(call().select("amount").order("id")).resolves.toEqual({
      data: null,
      error: { code: "42703", message: "column own_gifts.id does not exist" },
    });

    for (const query of [
      call().order("id"),
      call().select("id, amount").order("id"),
      call().select("amount").in("id", ["g1", "g2"]).order("id"),
      strictTableClient({ gifts }).from("gifts").select("amount").order("id"),
    ]) {
      await expect(query).resolves.toMatchObject({ error: null });
    }
  });
});
