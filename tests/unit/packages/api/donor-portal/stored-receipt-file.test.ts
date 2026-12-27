import { afterEach, describe, expect, it, vi } from "vitest";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { receiptFileRenderingOn } from "../../../../../packages/api/src/receipt-files/render-job";

import {
  EXPECTED_FILE_STATES,
  PORTAL_DONOR,
  receiptFixtureId,
  fakeAdmin,
  fileStateCases,
  fileStatesOf,
  portalWithFiles,
} from "./portal-admin-fake";

import type {
  DonorPortalDonationRow,
  DonorPortalReceiptFile,
} from "../../../../../packages/api/src/donor-portal/model";
import type { PostedEffectiveLineForTenant } from "../../../../../packages/api/src/shared/line-based-gifts";

afterEach(() => {
  vi.unstubAllEnvs();
});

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
  stripe_customer_configured: false,
};

const row = (
  over: Partial<DonorPortalDonationRow>,
): DonorPortalDonationRow => ({
  id: "g1",
  amount: 10_300,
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
  cents = 10_300,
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
    ...(receiptFiles && { receiptFiles }),
  });
}

const byId = (snapshot: ReturnType<typeof built>, id: string) =>
  defined(snapshot.donations.find((donation) => donation.id === id));

describe("AL-2681 P4b a gift with frozen receipt facts offers its stored file (rule 3)", () => {
  it("carries each posted gift's file on its history entry, by the posted gift, without legacy receiptUrl", () => {
    const snapshot = built(
      new Map<string, DonorPortalReceiptFile>([
        ["posted-line-based", READY("posted-line-based")],
        ["posted-old-path", { state: "pending" }],
        ["posted-imported", READY("posted-imported")],
      ]),
    );

    expect(byId(snapshot, "line-based")).toMatchObject({
      receiptFile: READY("posted-line-based"),
    });
    expect(byId(snapshot, "old-path")).toMatchObject({
      receiptFile: { state: "pending" },
    });
    expect(byId(snapshot, "posted-imported")).toMatchObject({
      receiptFile: READY("posted-imported"),
    });
    expect("receiptFile" in byId(snapshot, "old-path-no-facts")).toBe(false);

    for (const donation of snapshot.donations) {
      expect("receiptUrl" in donation, donation.id).toBe(false);
    }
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

describe("AL-2681 P4b the portal snapshot reads the donor's own stored files", () => {
  it("offers a ready file of a gift whose current facts are this donor's, by the organization, and nothing for another donor's", async () => {
    const posted = (postedGiftId: string, donationId: string | null) => ({
      tenant_id: "t-1",
      donor_id: PORTAL_DONOR,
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
      postedLines: [
        posted(receiptFixtureId(11), "g-1"),
        posted(receiptFixtureId(12), null),
      ],
      tables: {
        posted_gift_entries: [],
        gift_receipt_facts: [
          {
            id: receiptFixtureId(21),
            tenant_id: "t-1",
            posted_gift_id: receiptFixtureId(11),
            facts_version: 1,
            donor_id: PORTAL_DONOR,
          },
          {
            id: receiptFixtureId(22),
            tenant_id: "t-1",
            posted_gift_id: receiptFixtureId(12),
            facts_version: 1,
            donor_id: PORTAL_DONOR,
          },
          {
            id: receiptFixtureId(23),
            tenant_id: "t-1",
            posted_gift_id: receiptFixtureId(12),
            facts_version: 2,
            donor_id: receiptFixtureId(2),
          },
        ],
        gift_receipt_files: [
          {
            tenant_id: "t-1",
            facts_id: receiptFixtureId(21),
            template_version: 1,
            receipt_file_reissue_pending: false,
            claimed_at: null,
            status: "ready",
            pending_reason: null,
          },
          {
            tenant_id: "t-1",
            facts_id: receiptFixtureId(22),
            template_version: 1,
            receipt_file_reissue_pending: false,
            claimed_at: null,
            status: "ready",
            pending_reason: null,
          },
        ],
      },
    });

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
      loginEmail: null,
    });

    expect(
      snapshot.donations.find((donation) => donation.id === "g-1"),
    ).toMatchObject({
      receiptFile: {
        state: "ready",
        url: `/api/donor/receipt-files/${receiptFixtureId(11)}`,
      },
    });

    const moved = snapshot.donations.find(
      (donation) => donation.id === receiptFixtureId(12),
    );

    expect(moved && "receiptFile" in moved).toBe(false);

    const receiptReads = reads.filter(
      (entry) => entry.table === "donor_own_receipt_file_projections",
    );

    expect(receiptReads.length).toBeGreaterThan(0);

    for (const read of receiptReads) {
      expect(read.filters.tenant_id, read.table).toBe("t-1");
    }
  });

  it("(item 1, D-18 AL-2681: donor portal maps queued/rendering files to pending and held/failed/unknown-template files to unavailable) exposes pending, unavailable and ready projections without requiring rendering env in donor app", async () => {
    vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", undefined);
    expect(receiptFileRenderingOn()).toBe(false);
    const { client } = portalWithFiles(fileStateCases());

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
      loginEmail: null,
    });

    expect(fileStatesOf(snapshot)).toEqual(EXPECTED_FILE_STATES);
  });

  it("(item 3) asks for the file states of the gifts the snapshot shows, and of no other", async () => {
    const postedLine = (
      postedGiftId: string,
      input: { donationId?: string; date: string; cents?: number },
    ) => ({
      tenant_id: "t-1",
      donor_id: PORTAL_DONOR,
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
        postedLine("pg-shown", { donationId: "g-1", date: "2026-06-01" }),
        postedLine("pg-newer", { date: "2026-07-01" }),
        postedLine("pg-older", { date: "2026-01-01" }),
        postedLine("pg-nothing", { date: "2026-07-02", cents: 0 }),
      ],
      tables: {
        posted_gift_entries: [],
        gift_receipt_facts: [],
        gift_receipt_files: [],
      },
    });

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
      loginEmail: null,
    });

    const shown = snapshot.donations.map((donation) => donation.id);
    expect(shown).toContain("pg-newer");
    expect(shown).not.toContain("pg-older");
    expect(shown).not.toContain("pg-nothing");

    const asked = reads
      .filter((entry) => entry.table === "donor_own_receipt_file_projections")
      .flatMap((entry) => entry.lists.posted_gift_id ?? []);

    expect(
      [...new Set(asked)].sort((left, right) => {
        if (left === right) {
          return 0;
        }

        return left < right ? -1 : 1;
      }),
    ).toEqual(["pg-newer", "pg-shown"]);
  });
});
