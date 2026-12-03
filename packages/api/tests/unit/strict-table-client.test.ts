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

  it("refuses an embed, alias or cast in select, and select options", () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(() => from().select("id, fund:funds(id, name)")).toThrow(
      'select "fund:funds(id, name)" on "gifts" is not modelled',
    );
    expect(() => from().select("id, amount::text")).toThrow(
      'select "amount::text" on "gifts" is not modelled',
    );
    expect(() => from().select("id", { count: "exact" })).toThrow(
      'select(…, {"count":"exact"}) on "gifts" is not modelled',
    );
  });

  it("refuses a dotted column, which reaches an embedded resource, in a filter or an order", () => {
    const from = () => strictTableClient({ gifts }).from("gifts");
    expect(() => from().select("id").eq("post.tenant_id", "tenant-a")).toThrow(
      'eq("post.tenant_id") on "gifts" is not modelled',
    );
    expect(() => from().select("id").order("funds.name")).toThrow(
      'order("funds.name") on "gifts" is not modelled',
    );
  });

  it("orders by every key in turn, numbers as numbers and nulls as Postgres does", async () => {
    const ascending = await strictTableClient({ gifts })
      .from("gifts")
      .select("id")
      .order("tenant_id")
      .order("amount");
    expect(ascending.data).toEqual([gifts[2], gifts[1], gifts[3], gifts[0]]);

    const latestFirst = await strictTableClient({ gifts })
      .from("gifts")
      .select("id")
      .order("gift_date", { ascending: false })
      .order("id");
    expect(latestFirst.data).toEqual([gifts[0], gifts[2], gifts[1], gifts[3]]);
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
