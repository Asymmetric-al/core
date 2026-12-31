import { describe, expect, it } from "vitest";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { loadSharedGiftDisputes } from "../../../../../packages/api/src/admin/contribution-shared/gift-disputes";
import { sharedDisputeExcessText } from "../../../../../packages/api/src/admin/contribution-shared/gift-state-labels";
import { strictReadFetch } from "./organization-funds-fixture";

const TENANT = "tenant-1";

interface DisputeRow {
  [column: string]: string | number;
  id: string;
  tenant_id: string;
  donation_id: string;
  amount_cents: number;
  gift_cents: number;
  reserved_cents: number;
  currency: string;
  status: string;
}

let next = 0;

function dispute(row: Partial<DisputeRow>): DisputeRow {
  next += 1;

  const status = row.status ?? "open";
  const amount = row.amount_cents ?? 4000;
  const ofGift = row.gift_cents ?? amount;

  return {
    id: `dispute-${next}`,
    tenant_id: TENANT,
    donation_id: "gift-1",
    amount_cents: amount,
    gift_cents: ofGift,
    reserved_cents: status === "open" ? ofGift : 0,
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

  it.each(["open", "lost"])(
    "an %s dispute above what the gift had left says both amounts",
    async (status) => {
      expect(
        (
          await read([
            dispute({ status, amount_cents: 10_300, gift_cents: 6300 }),
          ])
        ).get("gift-1"),
      ).toEqual({
        state: status,
        amountCents: 6300,
        disputedCents: 10_300,
        currencyCode: "USD",
      });
    },
  );

  it("adds up both amounts when only one of the disputes is above the gift", async () => {
    const disputes = await read([
      dispute({ amount_cents: 6000 }),
      dispute({ amount_cents: 6000, gift_cents: 4000 }),
      dispute({ status: "lost", amount_cents: 900, gift_cents: 100 }),
    ]);

    expect(disputes.get("gift-1")).toEqual({
      state: "open",
      amountCents: 10_000,
      disputedCents: 12_000,
      currencyCode: "USD",
    });
    expect(sharedDisputeExcessText({ dispute: disputes.get("gift-1") })).toBe(
      "$120.00 disputed, $100.00 of it from this gift. The remaining $20.00 exceeded the gift balance when each dispute opened.",
    );
  });

  it("a dispute on a gift with nothing left says that none of it is the gift's", async () => {
    expect(
      (
        await read([
          dispute({ status: "lost", amount_cents: 10_300, gift_cents: 0 }),
        ])
      ).get("gift-1"),
    ).toEqual({
      state: "lost",
      amountCents: 0,
      disputedCents: 10_300,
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
