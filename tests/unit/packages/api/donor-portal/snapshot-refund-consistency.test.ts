import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  cacheTag: vi.fn(),
  cacheLife: vi.fn(),
}));

import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";

type Row = Record<string, unknown>;

class FakeQuery implements PromiseLike<{ data: Row[]; error: null }> {
  private filters: Array<(row: Row) => boolean> = [];
  private orders: Array<{ column: string; ascending: boolean }> = [];
  private limitCount: number | null = null;
  private window: { from: number; to: number } | null = null;

  constructor(private readonly rows: () => Row[]) {}

  select() {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  is(column: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }
  or() {
    return this;
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push({ column, ascending: options?.ascending ?? true });
    return this;
  }
  limit(count: number) {
    this.limitCount = count;
    return this;
  }
  range(from: number, to: number) {
    this.window = { from, to };
    return this;
  }
  private resolved() {
    let rows = this.rows().filter((row) => this.filters.every((f) => f(row)));
    for (const { column, ascending } of [...this.orders].reverse()) {
      rows = [...rows].sort((left, right) => {
        const compared = String(left[column] ?? "").localeCompare(
          String(right[column] ?? ""),
        );
        return ascending ? compared : -compared;
      });
    }
    if (this.window) rows = rows.slice(this.window.from, this.window.to + 1);
    if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
    return { data: rows.map((row) => ({ ...row })), error: null as null };
  }
  single() {
    const [first] = this.resolved().data;
    return Promise.resolve(
      first
        ? { data: first, error: null }
        : { data: null, error: { code: "PGRST116", message: "not found" } },
    );
  }
  maybeSingle() {
    return Promise.resolve({
      data: this.resolved().data[0] ?? null,
      error: null,
    });
  }
  then<T1 = { data: Row[]; error: null }, T2 = never>(
    ok?: ((value: { data: Row[]; error: null }) => T1 | PromiseLike<T1>) | null,
    fail?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): PromiseLike<T1 | T2> {
    return Promise.resolve(this.resolved()).then(ok, fail);
  }
}

const TENANT = "tenant-1";
const DONOR = "donor-1";
const FUND = "fund-1";

function donation(id: string, date: string, extra: Row = {}): Row {
  return {
    id,
    tenant_id: TENANT,
    donor_id: DONOR,
    fund_id: FUND,
    missionary_id: null,
    amount: 1000,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    intake_format: "legacy_header",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: date,
    created_at: `${date}T10:00:00.000Z`,
    updated_at: `${date}T10:00:00.000Z`,
    completed_at: null,
    processed_at: null,
    pledge_id: null,
    refunded_at: null,
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    fund: { id: FUND, name: "General Fund" },
    missionary: null,
    ...extra,
  };
}

function postedLine(postedGiftId: string, donationId: string, date: string) {
  return {
    tenant_id: TENANT,
    posted_gift_id: postedGiftId,
    donation_id: donationId,
    fund_id: FUND,
    missionary_id: null,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: false,
    gift_date: date,
    currency: "usd",
    effective_amount_cents: 0,
    fee_cover_amount_cents: 0,
    reversed_amount_cents: 0,
    recorded_outside_asym: false,
    posted_at: `${date}T12:00:00.000Z`,
  };
}

function refundLandsAfterFirstPostedRead() {
  const recent = donation("don-recent", "2026-12-06", {
    intake_format: "line_based",
    amount: 10000,
  });
  const fillers = Array.from({ length: 249 }, (_, index) =>
    donation(
      `don-filler-${String(index).padStart(3, "0")}`,
      `2026-11-${String((index % 28) + 1).padStart(2, "0")}`,
    ),
  );
  const offPage = donation("don-off-page", "2025-01-15", {
    intake_format: "line_based",
    amount: 8000,
  });
  const donations: Row[] = [recent, ...fillers, offPage];
  const recentLine = {
    ...postedLine("pg-recent", "don-recent", "2026-12-06"),
    effective_amount_cents: 10000,
  };
  const offPageLine = {
    ...postedLine("pg-off-page", "don-off-page", "2025-01-15"),
    effective_amount_cents: 8000,
  };
  const postedLines: Row[] = [recentLine, offPageLine];
  let committed = false;
  const commitRefunds = () => {
    committed = true;
    recent.refund_amount = 2000;
    recentLine.effective_amount_cents = 8000;
    offPage.refund_amount = 1000;
    offPageLine.effective_amount_cents = 7000;
  };
  const tables: Record<string, Row[]> = {
    profiles: [{ id: "prof-1", user_id: "user-1", display_name: "Ada" }],
    account_links: [
      { tenant_id: TENANT, user_id: "user-1", party_id: "party-1" },
    ],
    donors: [
      { id: DONOR, tenant_id: TENANT, party_id: "party-1", name: "Ada" },
    ],
    donations,
    staged_gifts: [
      { tenant_id: TENANT, donation_id: "don-recent", status: "posted" },
    ],
    funds: [{ id: FUND, tenant_id: TENANT, name: "General Fund" }],
    donor_pledges: [],
    donor_feed_preferences: [],
  };
  const client = {
    rpc(fn: string) {
      if (fn === "posted_gift_effective_lines_for_tenant") {
        const answer = postedLines.map((line) => ({ ...line }));
        if (!committed) commitRefunds();
        return new FakeQuery(() => answer);
      }
      if (fn === "line_based_gift_lines") {
        return new FakeQuery(() => [
          {
            donation_id: "don-recent",
            line_number: 1,
            fund_id: FUND,
            fund_name: "General Fund",
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
            amount: 10000,
          },
        ]);
      }
      if (
        fn === "donor_portal_lifetime" ||
        fn === "donor_portal_login_lifetime"
      ) {
        return new FakeQuery(() => [{ given_cents: 0, gift_count: 0 }]);
      }
      return new FakeQuery(() => []);
    },
    from(table: string) {
      return new FakeQuery(() => tables[table] ?? []);
    },
  };
  return client as never;
}

describe("donor portal snapshot: posted amounts and refunds from one consistent read (AL-2681 WP8c-2 Piece 7b)", () => {
  it("shows the original amount of a recent and an off-page gift unchanged when a refund lands between the posted and refund reads", async () => {
    const snapshot = await getDonorPortalSnapshot({
      supabaseAdmin: refundLandsAfterFirstPostedRead(),
      profileId: "prof-1",
      tenantId: TENANT,
    });

    const byId = new Map(snapshot.donations.map((gift) => [gift.id, gift]));
    expect(snapshot.donationsComplete).toBe(false);
    expect(byId.get("don-recent")).toMatchObject({
      amountCents: 10000,
      refundedAmountCents: 2000,
    });
    expect(byId.get("pg-off-page")).toMatchObject({
      amountCents: 8000,
      refundedAmountCents: 1000,
    });
  });
});
