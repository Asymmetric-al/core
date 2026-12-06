import { describe, expect, it } from "vitest";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";

import type {
  DonorPortalDonationRow,
  DonorPortalReceiptFile,
} from "../../../../../packages/api/src/donor-portal/model";
import type { PostedEffectiveLineForTenant } from "../../../../../packages/api/src/shared/line-based-gifts";

type Row = Record<string, unknown>;

const profile = {
  id: "p1",
  email: "giver@example.test",
  first_name: "Pat",
  last_name: "Giver",
  full_name: null,
  display_name: null,
  phone: null,
  avatar_url: null,
};

const donor = {
  id: "d1",
  tenant_id: "t1",
  profile_id: null,
  missionary_id: null,
  name: "Pat Giver",
  email: null,
  phone: null,
  mobile: null,
  preferred_contact: null,
  avatar_url: null,
  location: null,
  status: null,
  giving_preferences: null,
  total_given: null,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: null,
  frequency: null,
  joined_date: null,
  receipt_email_frequency: null,
  default_update_frequency: null,
  preferred_language: null,
  do_not_contact: null,
  do_not_email: null,
  has_active_pledge: null,
  stripe_customer_id: null,
};

const row = (
  over: Partial<DonorPortalDonationRow>,
): DonorPortalDonationRow => ({
  id: "g1",
  amount: 10300,
  currency: "usd",
  status: "completed",
  donation_type: null,
  payment_method: "card",
  is_recurring: false,
  recurring_interval: null,
  gift_date: "2026-11-27T00:00:00Z",
  created_at: "2026-11-27T00:00:00Z",
  completed_at: null,
  processed_at: null,
  stripe_payment_intent_id: null,
  stripe_charge_id: null,
  fund: null,
  missionary: null,
  ...over,
});

const line = (
  postedGiftId: string,
  donationId: string | null,
  cents = 10300,
): PostedEffectiveLineForTenant => ({
  tenant_id: donor.tenant_id,
  donor_id: donor.id,
  donation_id: donationId,
  posted_gift_id: postedGiftId,
  legal_entity_id: "entity-1",
  fund_id: "f1",
  missionary_id: null,
  gift_date: "2026-11-27",
  currency: "usd",
  effective_amount_cents: cents,
  recorded_outside_asym: false,
  is_anonymous: false,
  posted_at: "2026-11-27T00:00:00Z",
});

const READY = (id: string): DonorPortalReceiptFile => ({
  state: "ready",
  url: `/api/donor/receipt-files/${id}`,
});

function built(receiptFiles?: ReadonlyMap<string, DonorPortalReceiptFile>) {
  return buildDonorPortalSnapshot({
    profile,
    donor,
    donations: [
      row({
        id: "line-based",
        intake_format: "line_based",
        staged_gift: { status: "posted" },
        lines: [],
      }),
      row({
        id: "old-path",
        intake_format: "legacy_header",
        amount: 2500,
        gift_date: "2026-11-26T00:00:00Z",
      }),
      row({
        id: "old-path-no-facts",
        intake_format: "legacy_header",
        amount: 1500,
        gift_date: "2026-11-25T00:00:00Z",
      }),
    ],
    pledges: [],
    feedPreferences: null,
    now: new Date("2026-11-27T12:00:00Z"),
    postedGiftLines: [
      line("posted-line-based", "line-based"),
      line("posted-old-path", "old-path", 2500),
      line("posted-imported", null, 4000),
    ],
    ...(receiptFiles ? { receiptFiles } : {}),
  });
}

const byId = (snapshot: ReturnType<typeof built>, id: string) =>
  snapshot.donations.find((donation) => donation.id === id)!;

describe("AL-2681 P4b a gift with frozen receipt facts offers its stored file (rule 3)", () => {
  it("carries each posted gift's file on its history entry, by the posted gift, and leaves today's receipt link as it was", () => {
    const snapshot = built(
      new Map<string, DonorPortalReceiptFile>([
        ["posted-line-based", READY("posted-line-based")],
        ["posted-old-path", { state: "pending" }],
        ["posted-imported", READY("posted-imported")],
      ]),
    );
    expect(byId(snapshot, "line-based")).toMatchObject({
      receiptUrl: null,
      receiptFile: READY("posted-line-based"),
    });
    expect(byId(snapshot, "old-path")).toMatchObject({
      receiptUrl: "/api/donor/receipts/old-path",
      receiptFile: { state: "pending" },
    });
    expect(byId(snapshot, "posted-imported")).toMatchObject({
      receiptUrl: null,
      receiptFile: READY("posted-imported"),
    });
    expect(byId(snapshot, "old-path-no-facts")).toMatchObject({
      receiptUrl: "/api/donor/receipts/old-path-no-facts",
    });
    expect("receiptFile" in byId(snapshot, "old-path-no-facts")).toBe(false);
  });

  it("with no stored files, the snapshot is exactly as it was: no entry gains a field", () => {
    const before = built();
    const empty = built(new Map());
    expect(empty).toEqual(before);
    for (const donation of before.donations) {
      expect("receiptFile" in donation, donation.id).toBe(false);
    }
  });
});

function fakeAdmin(input: {
  donations: Row[];
  postedLines: Row[];
  tables: Record<string, Row[]>;
}) {
  const reads: Array<{
    table: string;
    filters: Record<string, unknown>;
    lists: Record<string, unknown[]>;
  }> = [];
  const client = {
    rpc: (fn: string) => {
      if (fn === "posted_gift_effective_lines_for_tenant") {
        return {
          range: (from: number, to: number) =>
            Promise.resolve({
              data: input.postedLines.slice(from, to + 1),
              error: null,
            }),
        };
      }
      return Promise.resolve({
        data:
          fn === "donor_portal_lifetime" || fn === "donor_portal_login_lifetime"
            ? [{ given_cents: 0, gift_count: 0 }]
            : [],
        error: null,
      });
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const lists: Record<string, unknown[]> = {};
      reads.push({ table, filters, lists });
      let span: [number, number] | null = null;
      let rows: Row[] | null = input.tables[table]
        ? [...input.tables[table]!]
        : null;
      const answer = () => {
        if (table === "profiles") {
          return {
            data: { id: "p-1", display_name: "Dana", user_id: "u-1" },
            error: null,
          };
        }
        if (table === "account_links") {
          return { data: { party_id: "party-1" }, error: null };
        }
        if (table === "donors") {
          return { data: [{ id: "d-1", tenant_id: "t-1" }], error: null };
        }
        if (table === "donations") {
          return { data: input.donations, error: null };
        }
        return {
          data: span && rows ? rows.slice(span[0], span[1] + 1) : rows,
          error: null,
        };
      };
      const query: Row = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          rows = rows?.filter((entry) => entry[column] === value) ?? null;
          return query;
        },
        in: (column: string, values: unknown[]) => {
          lists[column] = values;
          rows =
            rows?.filter((entry) => values.includes(entry[column])) ?? null;
          return query;
        },
        or: () => query,
        order: () => query,
        range: (from: number, to: number) => {
          span = [from, to];
          return query;
        },
        limit: () => query,
        single: () => Promise.resolve(answer()),
        maybeSingle: () => Promise.resolve(answer()),
        then: (ok: (value: unknown) => unknown) =>
          Promise.resolve(answer()).then(ok),
      };
      return query;
    },
  };
  return { client: client as never, reads };
}

describe("AL-2681 P4b the portal snapshot reads the donor's own stored files", () => {
  it("offers a ready file of a gift whose current facts are this donor's, by the organization, and nothing for another donor's", async () => {
    const posted = (postedGiftId: string, donationId: string | null) => ({
      tenant_id: "t-1",
      donor_id: "d-1",
      donation_id: donationId,
      posted_gift_id: postedGiftId,
      legal_entity_id: "entity-1",
      fund_id: null,
      missionary_id: null,
      gift_date: "2026-03-01",
      currency: "usd",
      effective_amount_cents: 1000,
      recorded_outside_asym: false,
      is_anonymous: false,
      posted_at: "2026-03-01T00:00:00Z",
    });
    const { client, reads } = fakeAdmin({
      donations: [
        {
          id: "g-1",
          amount: 1000,
          currency: "usd",
          status: "completed",
          gift_date: "2026-03-02",
          created_at: "2026-03-02T00:00:00.000Z",
        },
      ],
      postedLines: [posted("pg-own", "g-1"), posted("pg-moved", null)],
      tables: {
        gift_receipt_facts: [
          {
            id: "f-own",
            tenant_id: "t-1",
            posted_gift_id: "pg-own",
            facts_version: 1,
            donor_id: "d-1",
          },
          {
            id: "f-moved-1",
            tenant_id: "t-1",
            posted_gift_id: "pg-moved",
            facts_version: 1,
            donor_id: "d-1",
          },
          {
            id: "f-moved-2",
            tenant_id: "t-1",
            posted_gift_id: "pg-moved",
            facts_version: 2,
            donor_id: "d-other",
          },
        ],
        gift_receipt_files: [
          {
            tenant_id: "t-1",
            facts_id: "f-own",
            template_version: 1,
            status: "ready",
            pending_reason: null,
          },
          {
            tenant_id: "t-1",
            facts_id: "f-moved-1",
            template_version: 1,
            status: "ready",
            pending_reason: null,
          },
        ],
      },
    });

    const snapshot = await getDonorPortalSnapshot({
      supabaseAdmin: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(
      snapshot.donations.find((donation) => donation.id === "g-1"),
    ).toMatchObject({
      receiptFile: { state: "ready", url: "/api/donor/receipt-files/pg-own" },
    });
    const moved = snapshot.donations.find(
      (donation) => donation.id === "pg-moved",
    );
    expect(moved && "receiptFile" in moved).toBe(false);
    for (const read of reads.filter((entry) =>
      entry.table.startsWith("gift_receipt_"),
    )) {
      expect(read.filters.tenant_id, read.table).toBe("t-1");
    }
  });

  it("(item 3) asks for the file states of the gifts the snapshot shows, and of no other", async () => {
    const line = (
      postedGiftId: string,
      input: { donationId?: string; date: string; cents?: number },
    ) => ({
      tenant_id: "t-1",
      donor_id: "d-1",
      donation_id: input.donationId ?? null,
      posted_gift_id: postedGiftId,
      legal_entity_id: "entity-1",
      fund_id: null,
      missionary_id: null,
      gift_date: input.date,
      currency: "usd",
      effective_amount_cents: input.cents ?? 1000,
      recorded_outside_asym: false,
      is_anonymous: false,
      posted_at: `${input.date}T00:00:00Z`,
    });
    const donations = Array.from({ length: 251 }, (_, index) => ({
      id: `g-${index + 1}`,
      amount: 1000,
      currency: "usd",
      status: "completed",
      gift_date: "2026-06-01",
      created_at: "2026-06-01T00:00:00.000Z",
    }));
    const { client, reads } = fakeAdmin({
      donations,
      postedLines: [
        line("pg-shown", { donationId: "g-1", date: "2026-06-01" }),
        line("pg-newer", { date: "2026-07-01" }),
        line("pg-older", { date: "2026-01-01" }),
        line("pg-nothing", { date: "2026-07-02", cents: 0 }),
      ],
      tables: { gift_receipt_facts: [], gift_receipt_files: [] },
    });

    const snapshot = await getDonorPortalSnapshot({
      supabaseAdmin: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    const shown = snapshot.donations.map((donation) => donation.id);
    expect(shown).toContain("pg-newer");
    expect(shown).not.toContain("pg-older");
    expect(shown).not.toContain("pg-nothing");
    const asked = reads
      .filter((entry) => entry.table === "gift_receipt_facts")
      .flatMap((entry) => entry.lists.posted_gift_id ?? []);
    expect([...new Set(asked)].sort()).toEqual(["pg-newer", "pg-shown"]);
  });
});
