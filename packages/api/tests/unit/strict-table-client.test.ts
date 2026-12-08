import { describe, expect, it } from "vitest";

import { strictTableClient } from "../fixtures/strict-table-client";

const gifts = [
  { id: "g1", tenant_id: "tenant-b", amount: 9, gift_date: null },
  { id: "g2", tenant_id: "tenant-a", amount: 10, gift_date: "2026-01-02" },
  { id: "g3", tenant_id: "tenant-a", amount: 9, gift_date: null },
  { id: "g4", tenant_id: "tenant-a", amount: 100, gift_date: "2026-01-01" },
];

describe("strict table fake", () => {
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
    expect(
      await strictTableClient({ gifts })
        .from("gifts")
        .select("id", { count: "exact" })
        .eq("tenant_id", "tenant-a")
        .order("amount", { ascending: false })
        .limit(1),
    ).toEqual({ data: [{ id: "g4" }], error: null, count: 3 });
  });

  it("answers a head-only exact count with null data after applying filters", async () => {
    expect(
      await strictTableClient({ gifts })
        .from("gifts")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", "tenant-a")
        .in("amount", [9, 10, 100])
        .limit(1),
    ).toEqual({ data: null, error: null, count: 3 });

    expect(
      await strictTableClient({ gifts })
        .from("gifts")
        .select("id", { head: true, count: "exact" })
        .eq("tenant_id", "tenant-b"),
    ).toEqual({ data: null, error: null, count: 1 });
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
    expect(
      await strictTableClient({ gifts })
        .from("gifts")
        .select("id, amount, refunded_at")
        .eq("id", "g2")
        .single(),
    ).toEqual({
      data: { id: "g2", amount: 10, refunded_at: null },
      error: null,
    });
  });

  it("answers single and maybeSingle as PostgREST does, and a seeded failure as an error", async () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(await from().select("id").eq("id", "g9").maybeSingle()).toEqual({
      data: null,
      error: null,
    });
    for (const query of [
      from().select("id").eq("tenant_id", "tenant-a").maybeSingle(),
      from().select("id").eq("id", "g9").single(),
    ])
      expect(await query).toMatchObject({
        data: null,
        error: { code: "PGRST116" },
      });
    expect(
      await strictTableClient({}, { failures: { gifts: { message: "down" } } })
        .from("gifts")
        .select("id"),
    ).toEqual({ data: null, error: { message: "down" } });
  });
});
