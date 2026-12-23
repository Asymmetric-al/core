import { describe, expect, it } from "vitest";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { loadSharedGiftDisputes } from "../../../../../packages/api/src/admin/contribution-shared/gift-disputes";
import { strictReadFetch } from "./organization-funds-fixture";

const TENANT = "tenant-1";

interface DisputeRow {
  [column: string]: string | number;
  id: string;
  tenant_id: string;
  donation_id: string;
  amount_cents: number;
  reserved_cents: number;
  currency: string;
  status: string;
}

let next = 0;

function dispute(row: Partial<DisputeRow>): DisputeRow {
  next += 1;

  const status = row.status ?? "open";
  const amount = row.amount_cents ?? 4000;

  return {
    id: `dispute-${next}`,
    tenant_id: TENANT,
    donation_id: "gift-1",
    amount_cents: amount,
    reserved_cents: status === "open" ? amount : 0,
    currency: "usd",
    status,
    ...row,
  };
}

function disputeReads(rows: DisputeRow[]) {
  const calls: string[] = [];

  const client = createFakeSupabaseClient(
    strictReadFetch({ gift_disputes: rows }, (table) => {
      calls.push(table);
    }),
  );

  return { calls, client };
}

const read = (rows: DisputeRow[], ids: string[] = ["gift-1"]) =>
  loadSharedGiftDisputes(disputeReads(rows).client, TENANT, ids);

describe("the dispute on a gift (FR-116)", () => {
  it("an open dispute says what is held", async () => {
    expect([...(await read([dispute({ status: "open" })]))]).toEqual([
      ["gift-1", { state: "open", amountCents: 4000, currencyCode: "USD" }],
    ]);
  });

  it("a lost dispute says what was taken", async () => {
    expect([...(await read([dispute({ status: "lost" })]))]).toEqual([
      ["gift-1", { state: "lost", amountCents: 4000, currencyCode: "USD" }],
    ]);
  });

  it.each(["won", "warning", "closed"])(
    "a %s dispute says nothing",
    async (status) => {
      expect((await read([dispute({ status })])).size).toBe(0);
    },
  );

  it("an open dispute wins over a lost one, and amounts of the same state add up", async () => {
    const disputes = await read(
      [
        dispute({ status: "lost", amount_cents: 900 }),
        dispute({ status: "open", amount_cents: 1000 }),
        dispute({ status: "open", amount_cents: 500 }),
        dispute({ status: "lost", amount_cents: 800 }),
        dispute({
          status: "lost",
          donation_id: "gift-2",
          amount_cents: 700,
        }),
        dispute({
          status: "lost",
          donation_id: "gift-2",
          amount_cents: 300,
        }),
        dispute({
          status: "won",
          donation_id: "gift-2",
          amount_cents: 9999,
        }),
      ],
      ["gift-1", "gift-2"],
    );

    expect(disputes.get("gift-1")).toEqual({
      state: "open",
      amountCents: 1500,
      currencyCode: "USD",
    });
    expect(disputes.get("gift-2")).toEqual({
      state: "lost",
      amountCents: 1000,
      currencyCode: "USD",
    });
  });

  it("another organization's dispute is not read", async () => {
    expect((await read([dispute({ tenant_id: "tenant-2" })])).size).toBe(0);
  });

  it("a read that fails is an error, never a gift without a dispute", async () => {
    await expect(
      loadSharedGiftDisputes(
        createFakeSupabaseClient(async () =>
          Response.json({ code: "57014", message: "timeout" }, { status: 500 }),
        ),
        TENANT,
        ["gift-1"],
      ),
    ).rejects.toThrow("Could not read the gifts' disputes.");
  });

  it("reads nothing when no gift can have one, and reads a long page in parts", async () => {
    const none = disputeReads([]);
    await loadSharedGiftDisputes(none.client, TENANT, []);
    expect(none.calls).toEqual([]);

    const many = disputeReads([dispute({ donation_id: "gift-319" })]);

    const disputes = await loadSharedGiftDisputes(
      many.client,
      TENANT,
      Array.from({ length: 320 }, (_, index) => `gift-${index}`),
    );

    expect(many.calls).toHaveLength(3);
    expect([...disputes.keys()]).toEqual(["gift-319"]);
  });
});
