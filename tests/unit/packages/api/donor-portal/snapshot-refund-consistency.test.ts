import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  cacheTag: vi.fn(),
  cacheLife: vi.fn(),
}));

import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

type Row = Record<string, unknown>;

class FakeQuery implements PromiseLike<{ data: Row[]; error: null }> {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private readonly orders: { column: string; ascending: boolean }[] = [];
  private limitCount: number | null = null;
  private window: { from: number; to: number } | null = null;
  private columns = "";
  private exactCount = false;

  constructor(
    private readonly rows: () => Row[],
    private readonly answered?: (columns: string) => void,
  ) {}

  select(columns?: string, options?: { count?: string }) {
    this.exactCount = options?.count === "exact";
    this.columns = columns ?? "";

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
    this.filters.push((row) => row.outside_page_filter !== true);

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

    if (this.window) {
      rows = rows.slice(this.window.from, this.window.to + 1);
    }

    if (this.limitCount !== null) {
      rows = rows.slice(0, this.limitCount);
    }

    const data = rows.map((row) => ({ ...row }));
    this.answered?.(this.columns);

    return {
      data,
      count: this.exactCount ? rows.length : null,
      error: null as null,
    };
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
const OTHER_TENANT = "tenant-2";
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

function giftPageRows(
  donations: Row[],
  postedLines: Row[],
  args: Row,
  linesByDonation: Record<string, Row[]>,
  stagedByDonation: Record<string, Row>,
) {
  const visible = donations
    .filter((row) => row.outside_page_filter !== true)
    .sort(
      (left, right) =>
        String(right.gift_date ?? "").localeCompare(
          String(left.gift_date ?? ""),
        ) || String(left.id).localeCompare(String(right.id)),
    );

  const intakesComplete = visible.length <= 250;
  const donationById = new Map(donations.map((row) => [String(row.id), row]));

  const rows = new Map<
    string,
    {
      gift_key: string;
      donation: Row | null;
      posted_lines: Row[];
      intakes_complete: boolean;
    }
  >();

  function slot(key: string) {
    const existing = rows.get(key);

    if (existing) {
      return existing;
    }

    const next = {
      gift_key: key,
      donation: null as Row | null,
      posted_lines: [] as Row[],
      intakes_complete: intakesComplete,
    };

    rows.set(key, next);

    return next;
  }

  for (const row of visible.slice(0, 250)) {
    const id = String(row.id);
    slot(`i:${id}`).donation = {
      ...row,
      ...(linesByDonation[id] ? { lines: linesByDonation[id] } : {}),
      ...(stagedByDonation[id] ? { staged_gift: stagedByDonation[id] } : {}),
    };
  }

  for (const line of postedLines) {
    const donationId = line.donation_id ? String(line.donation_id) : null;

    const key = donationId
      ? `i:${donationId}`
      : `p:${String(line.posted_gift_id)}`;

    const intake = donationId ? donationById.get(donationId) : undefined;
    slot(key).posted_lines.push({
      ...line,
      fund_name: "General Fund",
      refundedAmountCents: Math.max(0, Number(intake?.refund_amount ?? 0)),
    });
  }

  return [...rows.values()]
    .filter((row) => row.gift_key > String(args.p_after))
    .sort((left, right) => (left.gift_key < right.gift_key ? -1 : 1))
    .slice(0, Number(args.p_limit));
}

function refundLandsAfterFirstPostedRead() {
  const recent = donation("don-recent", "2026-12-06", {
    intake_format: "line_based",
    amount: 10_000,
  });

  const offPage = donation("don-off-page", "2026-11-20", {
    intake_format: "line_based",
    amount: 8000,
    outside_page_filter: true,
  });

  const donations: Row[] = [recent, offPage];

  const recentLine = {
    ...postedLine("pg-recent", "don-recent", "2026-12-06"),
    effective_amount_cents: 10_000,
  };

  const offPageLine = {
    ...postedLine("pg-off-page", "don-off-page", "2026-11-20"),
    effective_amount_cents: 8000,
  };

  const postedLines: Row[] = [recentLine, offPageLine];

  const linesByDonation = {
    "don-recent": [
      {
        donation_id: "don-recent",
        line_number: 1,
        fund_id: FUND,
        fund_name: "General Fund",
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: false,
        amount: 10_000,
      },
    ],
  };

  const stagedByDonation = { "don-recent": { status: "posted" } };
  let committed = false;

  const commitRefunds = () => {
    committed = true;
    recent.refund_amount = 2000;
    recentLine.effective_amount_cents = 8000;
    offPage.refund_amount = 1000;
    offPageLine.effective_amount_cents = 7000;
  };

  const postedGiftEntries: Row[] = [
    {
      id: "pge-other-tenant-1",
      tenant_id: OTHER_TENANT,
      posted_gift_id: "pg-recent",
      entry_kind: "refund_reversal",
    },
  ];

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
    rpc(fn: string, args: Row = {}) {
      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        const answer = giftPageRows(
          donations,
          postedLines,
          args,
          linesByDonation,
          stagedByDonation,
        );

        if (!committed) {
          commitRefunds();
        }

        return new FakeQuery(() => answer);
      }

      if (
        fn === "donor_own_lifetime" ||
        fn === "donor_portal_lifetime" ||
        fn === "donor_portal_login_lifetime"
      ) {
        return new FakeQuery(() => [{ given_cents: 0, gift_count: 0 }]);
      }

      if (fn === "donor_own_refund_entry_count") {
        const ids = new Set<string>(
          Array.isArray(args.p_posted_gift_ids)
            ? (args.p_posted_gift_ids as string[])
            : [],
        );

        const count = postedGiftEntries.filter(
          (row) =>
            row.tenant_id === TENANT &&
            ids.has(String(row.posted_gift_id)) &&
            (row.entry_kind === "refund_reversal" ||
              row.entry_kind === "refund_reinstatement"),
        ).length;

        return Promise.resolve({ data: count, error: null });
      }

      if (fn === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      return new FakeQuery(() => []);
    },
    from(table: string) {
      if (table === "posted_gift_entries") {
        return strictTableClient({
          posted_gift_entries: postedGiftEntries,
        }).from(table);
      }

      return new FakeQuery(() => tables[table] ?? []);
    },
  };

  return client as never;
}

type Ledger = {
  gift: Row;
  line: Row;
  refund: (cents: number, at: string | null) => void;
  addOtherTenantRefundEntry: (
    kind?: "refund_reversal" | "refund_reinstatement",
  ) => void;
};

function racingLedger(input: {
  donations?: Row[];
  legacy?: boolean;
  initiallyRefunded?: boolean;
  afterRecentRead?: (call: number, ledger: Ledger) => void;
  afterPosted?: (call: number, ledger: Ledger) => void;
  afterLifetime?: (call: number, ledger: Ledger) => void;
  afterRefundRead?: (call: number, ledger: Ledger) => void;
  giftDate?: string;
  offPage?: boolean;
}) {
  const date = input.giftDate ?? "2026-12-06";

  const gift = donation("don-raced", date, {
    intake_format: input.legacy ? "legacy_header" : "line_based",
    amount: 10_000,
    ...(input.offPage ? { outside_page_filter: true } : {}),
  });

  const line = {
    ...postedLine("pg-raced", "don-raced", date),
    effective_amount_cents: 10_000,
  };

  const entries: Row[] = [
    {
      id: "pge-other-tenant-seed",
      tenant_id: OTHER_TENANT,
      posted_gift_id: line.posted_gift_id,
      entry_kind: "refund_reversal",
    },
  ];

  const ledger: Ledger = {
    gift,
    line,
    refund(cents, at) {
      if (!input.legacy) {
        entries.push({
          id: `pge-${entries.length + 1}`,
          tenant_id: TENANT,
          posted_gift_id: line.posted_gift_id,
          entry_kind:
            cents > Number(gift.refund_amount)
              ? "refund_reversal"
              : "refund_reinstatement",
        });
      }

      gift.refund_amount = cents;
      gift.refunded_at = at;
      line.effective_amount_cents = 10_000 - cents;
    },
    addOtherTenantRefundEntry(kind = "refund_reversal") {
      entries.push({
        id: `pge-other-${entries.length + 1}`,
        tenant_id: OTHER_TENANT,
        posted_gift_id: line.posted_gift_id,
        entry_kind: kind,
      });
    },
  };

  if (input.initiallyRefunded) {
    ledger.refund(2000, "2026-12-07T10:00:00.000Z");
  }

  const calls = {
    posted: 0,
    lifetime: 0,
    refundRead: 0,
    recent: 0,
    refundCounts: [] as number[],
  };

  const donations = [gift, ...(input.donations ?? [])];

  const tables: Record<string, Row[]> = {
    profiles: [{ id: "prof-1", user_id: "user-1", display_name: "Ada" }],
    account_links: [
      { tenant_id: TENANT, user_id: "user-1", party_id: "party-1" },
    ],
    donors: [
      { id: DONOR, tenant_id: TENANT, party_id: "party-1", name: "Ada" },
    ],
    donations,
    posted_gift_entries: entries,
    staged_gifts: [
      { tenant_id: TENANT, donation_id: "don-raced", status: "posted" },
    ],
    funds: [{ id: FUND, tenant_id: TENANT, name: "General Fund" }],
    donor_pledges: [],
    donor_feed_preferences: [],
  };

  const linesByDonation = {
    "don-raced": [
      {
        donation_id: "don-raced",
        line_number: 1,
        fund_id: FUND,
        fund_name: "General Fund",
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: false,
        amount: 10_000,
      },
    ],
  };

  const stagedByDonation = { "don-raced": { status: "posted" } };

  const client = {
    rpc(fn: string, args: Row = {}) {
      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        const answer = giftPageRows(
          donations,
          input.legacy ? [] : [{ ...line }],
          args,
          linesByDonation,
          stagedByDonation,
        );

        if (answer.length < Number(args.p_limit ?? 100)) {
          input.afterRecentRead?.(++calls.recent, ledger);

          if (!input.legacy) {
            calls.posted += 1;
            input.afterPosted?.(calls.posted, ledger);
          }
        }

        return new FakeQuery(() => answer);
      }

      if (
        fn === "donor_own_lifetime" ||
        fn === "donor_portal_lifetime" ||
        fn === "donor_portal_login_lifetime"
      ) {
        const answer = [
          { given_cents: line.effective_amount_cents, gift_count: 1 },
        ];

        calls.lifetime += 1;
        input.afterLifetime?.(calls.lifetime, ledger);

        return new FakeQuery(() => answer);
      }

      if (fn === "donor_own_refund_entry_count") {
        const ids = new Set<string>(
          Array.isArray(args.p_posted_gift_ids)
            ? (args.p_posted_gift_ids as string[])
            : [],
        );

        const count = entries.filter(
          (row) =>
            row.tenant_id === TENANT &&
            ids.has(String(row.posted_gift_id)) &&
            (row.entry_kind === "refund_reversal" ||
              row.entry_kind === "refund_reinstatement"),
        ).length;

        return Promise.resolve({ data: count, error: null }).then((result) => {
          calls.refundRead += 1;
          calls.refundCounts.push(count);
          input.afterRefundRead?.(calls.refundRead, ledger);

          return result;
        });
      }

      if (fn === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      return new FakeQuery(() => []);
    },
    from(table: string) {
      if (table === "posted_gift_entries") {
        const query = strictTableClient({
          posted_gift_entries: entries,
        }).from(table);

        const originalThen = query.then.bind(query);
        query.then = <A, B = never>(
          resolve?: Parameters<typeof originalThen<A, B>>[0],
          reject?: Parameters<typeof originalThen<A, B>>[1],
        ) =>
          Promise.resolve(originalThen())
            .then((result) => {
              calls.refundRead += 1;

              if (typeof result.count === "number") {
                calls.refundCounts.push(result.count);
              }

              input.afterRefundRead?.(calls.refundRead, ledger);

              return result;
            })
            .then(resolve, reject);

        return query;
      }

      return new FakeQuery(() => tables[table] ?? []);
    },
  };

  return { client: client as never, calls };
}

const snapshotOf = (client: never) =>
  getDonorPortalSnapshot({
    sessionClient: client,
    profileId: "prof-1",
    tenantId: TENANT,
  });

describe("donor portal snapshot: posted amounts and refunds from one consistent read (AL-2681 WP8c-2 Piece 7b)", () => {
  it("shows the original amount of a recent and an off-page gift unchanged when a refund lands between the posted and refund reads", async () => {
    const snapshot = await getDonorPortalSnapshot({
      sessionClient: refundLandsAfterFirstPostedRead(),
      profileId: "prof-1",
      tenantId: TENANT,
    });

    const byId = new Map(snapshot.donations.map((gift) => [gift.id, gift]));
    expect(byId.has("don-off-page")).toBe(false);
    expect(byId.get("don-recent")).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 2000,
    });
    expect(byId.get("pg-off-page")).toMatchObject({
      amountCents: 8000,
      refundedAmountCents: 1000,
    });
  });

  it("never accepts two equal reads when the ledger moved between them (refund, reinstatement, second refund)", async () => {
    const { client } = racingLedger({
      afterPosted: (call, ledger) => {
        if (call === 1) {
          ledger.refund(2000, "2026-12-07T10:00:01.000Z");
        }

        if (call === 2) {
          ledger.refund(2000, "2026-12-07T10:00:03.000Z");
        }
      },
      afterRefundRead: (call, ledger) => {
        if (call === 1) {
          ledger.refund(0, null);
        }
      },
    });

    const snapshot = await snapshotOf(client);
    const gift = snapshot.donations.find((row) => row.id === "don-raced");
    expect(gift?.amountCents).not.toBe(12_000);
    expect(gift).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 2000,
    });
  });

  it("keeps the $100 original when two reinstatements leave the same zero refund balance", async () => {
    const { client } = racingLedger({
      initiallyRefunded: true,
      afterPosted(call, ledger) {
        if (call <= 2) {
          ledger.refund(0, null);
        }
      },
      afterRefundRead(call, ledger) {
        if (call === 1) {
          ledger.refund(2000, "2026-12-07T10:00:02.000Z");
        }
      },
    });

    const snapshot = await snapshotOf(client);
    expect(
      snapshot.donations.find((row) => row.id === "don-raced"),
    ).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 0,
    });
    expect(snapshot.summary.lifetimeGivenCents).toBe(10_000);
  });

  it("returns the same legacy refund in the recent gift and lifetime when it commits just after the page read", async () => {
    const { client } = racingLedger({
      legacy: true,
      afterRecentRead(call, ledger) {
        if (call === 1) {
          ledger.refund(2000, "2026-12-07T10:00:01.000Z");
        }
      },
    });

    const snapshot = await snapshotOf(client);
    expect(snapshot.summary.lifetimeGivenCents).toBe(8000);
    expect(snapshot.donations).toHaveLength(1);
    expect(snapshot.donations[0]).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 2000,
    });
  });

  it("reads the lifetime total inside the same consistent read", async () => {
    const { client, calls } = racingLedger({
      afterLifetime: (call, ledger) => {
        if (call === 1) {
          ledger.refund(2000, "2026-12-07T10:00:01.000Z");
        }
      },
    });

    const snapshot = await snapshotOf(client);
    const gift = snapshot.donations.find((row) => row.id === "don-raced");
    expect(gift).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 2000,
    });
    expect(snapshot.summary.lifetimeGivenCents).toBe(8000);
    expect(calls.lifetime).toBeGreaterThan(1);
  });

  it("keeps a capped history's off-page posted gift tied on the boundary date, with its original and refunded amounts", async () => {
    const fillers = Array.from({ length: 250 }, (_, i) =>
      donation(
        `don-filler-${String(i).padStart(3, "0")}`,
        new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      ),
    );

    const recent = donation("don-recent", "2026-12-06");

    const { client } = racingLedger({
      donations: [...fillers, recent],
      giftDate: "2026-01-02",
      offPage: true,
      afterPosted: (call, ledger) => {
        if (call === 1) {
          ledger.refund(1000, "2026-12-07T10:00:01.000Z");
        }
      },
    });

    const snapshot = await snapshotOf(client);
    const ids = new Set(snapshot.donations.map((row) => row.id));
    expect(ids.has("don-filler-000")).toBe(false);
    expect(ids.has("don-filler-001")).toBe(true);
    expect(ids.has("don-raced")).toBe(false);
    expect(
      snapshot.donations.find((row) => row.id === "pg-raced"),
    ).toMatchObject({
      date: expect.stringContaining("2026-01-02"),
      amountCents: 10_000,
      refundedAmountCents: 1000,
    });
  });

  it("excludes another tenant's posted_gift_entries refund rows from tenant-1's refund entry count", async () => {
    const { client, calls } = racingLedger({
      afterRefundRead(call, ledger) {
        ledger.addOtherTenantRefundEntry(
          call % 2 === 1 ? "refund_reversal" : "refund_reinstatement",
        );
      },
    });

    const snapshot = await snapshotOf(client);
    expect(
      snapshot.donations.find((row) => row.id === "don-raced"),
    ).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 0,
    });
    expect(calls.refundRead).toBe(2);
    expect(calls.refundCounts).toEqual([0, 0]);
  });
});
