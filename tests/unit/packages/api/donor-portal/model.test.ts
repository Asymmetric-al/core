import { describe, expect, it } from "vitest";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";

type SnapshotInput = Parameters<typeof buildDonorPortalSnapshot>[0];

const donorDetails = {
  name: null,
  email: null,
  phone: null,
  mobile: null,
  preferred_contact: null,
  avatar_url: null,
  location: null,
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
};

function donationRow(id: string, status: string, amount: number) {
  return {
    id,
    amount,
    currency: "usd",
    status,
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: "2026-05-01T00:00:00.000Z",
    created_at: "2026-05-01T00:00:00.000Z",
    completed_at: null,
    processed_at: null,
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    fund: null,
    missionary: null,
  } satisfies SnapshotInput["donations"][number];
}

describe("donor portal gift status", () => {
  it("names each gift Paid, Processing, Failed or Refunded, and counts only paid gifts this year", () => {
    const input = {
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "profile-1",
        email: null,
        first_name: "Ada",
        last_name: null,
        full_name: null,
        display_name: null,
        phone: null,
        avatar_url: null,
      },
      donor: {
        ...donorDetails,
        id: "donor-1",
        tenant_id: "tenant-1",
        profile_id: "profile-1",
        status: "active",
        giving_preferences: {},
      },
      donations: [
        donationRow("paid", "completed", 5000),
        donationRow("processing", "pending", 2000),
        donationRow("failed", "failed", 3000),
        donationRow("refunded", "refunded", 4000),
      ],
      pledges: [],
      feedPreferences: null,
    };

    const snapshot = buildDonorPortalSnapshot(input);

    expect(snapshot.donations.map((gift) => [gift.id, gift.status])).toEqual([
      ["paid", "Paid"],
      ["processing", "Processing"],
      ["failed", "Failed"],
      ["refunded", "Refunded"],
    ]);
    expect(snapshot.summary.yearToDateCents).toBe(5000);
  });
});

describe("the year a donor's gift counts in", () => {
  const profile = {
    id: "profile-1",
    email: null,
    first_name: "Ada",
    last_name: null,
    full_name: null,
    display_name: null,
    phone: null,
    avatar_url: null,
  };

  const donor = {
    ...donorDetails,
    id: "donor-1",
    tenant_id: "tenant-1",
    profile_id: "profile-1",
    status: "active",
    giving_preferences: {},
  };

  const line = {
    posted_gift_id: "posted-online",
    donation_id: "online",
    donor_id: "donor-1",
    fund_id: null,
    missionary_id: null,
    currency: "usd",
    gift_date: "2025-12-31",
    posted_at: "2026-01-01T04:05:00.000Z",
    recorded_outside_asym: false,
    is_anonymous: false,
    effective_amount_cents: 5000,
    tenant_id: "tenant-1",
    legal_entity_id: "issuer-1",
    fund_name: "General",
    worker_public_name: null,
  };

  it("is the stored gift date's year, also when the payment settled after midnight UTC", () => {
    const snapshot = buildDonorPortalSnapshot({
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile,
      donor,
      donations: [
        {
          ...donationRow("online", "completed", 5000),
          gift_date: "2025-12-31",
          created_at: "2026-01-01T03:59:00.000Z",
          completed_at: "2026-01-01T04:00:00.000Z",
        },
      ],
      pledges: [],
      feedPreferences: null,
      postedGiftLines: [
        line,
        {
          ...line,
          posted_gift_id: "imported",
          donation_id: null,
          recorded_outside_asym: true,
        },
      ],
    });

    expect(
      snapshot.donations.map((gift) => [gift.id, gift.statementYear]),
    ).toEqual(
      expect.arrayContaining([
        ["online", 2025],
        ["imported", 2025],
      ]),
    );
    expect(snapshot.summary.yearToDateCents).toBe(0);
  });
});

describe("donor portal gift recipient", () => {
  it("names an unnamed missionary by the fund the gift went to", () => {
    const input = {
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "p",
        email: null,
        first_name: "Ada",
        last_name: null,
        full_name: null,
        display_name: null,
        phone: null,
        avatar_url: null,
      },
      donor: {
        ...donorDetails,
        id: "donor-1",
        tenant_id: "tenant-1",
        profile_id: "p",
        status: "active",
        giving_preferences: {},
      },
      donations: [
        {
          ...donationRow("g", "completed", 3000),
          fund: { id: "f", name: "Nairobi Water Wells" },
          missionary: { id: "m", worker_public_name: null, profile: null },
        },
      ],
      pledges: [],
      feedPreferences: null,
    };

    const snapshot = buildDonorPortalSnapshot(input);

    expect(snapshot.donations[0]?.missionary).toEqual({
      id: "m",
      name: "Nairobi Water Wells",
      avatarUrl: null,
    });
  });
});

describe("donor portal worker names (AL-2678 r1)", () => {
  const worker = (name: string | null) => ({
    id: `m-${name ?? "none"}`,
    worker_public_name: name,
    profile: { id: "worker-profile", avatar_url: null },
  });

  const pledgeRow = (id: string, missionary: ReturnType<typeof worker>) => ({
    id,
    amount: 1000,
    currency: "usd",
    frequency: "monthly",
    status: "active",
    start_date: null,
    end_date: null,
    next_payment_date: null,
    next_charge_at: null,
    stripe_subscription_id: null,
    stripe_payment_method_id: null,
    payment_method: null,
    total_paid: null,
    total_expected: null,
    payments_completed: null,
    payments_remaining: null,
    fund: null,
    missionary,
  });

  it("names a gift's and a recurring gift's worker by worker_public_name only, and a worker with none as Missionary support, or by the gift's fund", () => {
    const input = {
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "p",
        email: null,
        first_name: "Ada",
        last_name: null,
        full_name: null,
        display_name: null,
        phone: null,
        avatar_url: null,
      },
      donor: {
        ...donorDetails,
        id: "donor-1",
        tenant_id: "tenant-1",
        profile_id: "p",
        status: "active",
        giving_preferences: {},
      },
      donations: [
        {
          ...donationRow("cedar", "completed", 1000),
          missionary: worker("Cedar"),
        },
        {
          ...donationRow("none", "completed", 1000),
          missionary: worker(null),
        },
        {
          ...donationRow("fund", "completed", 1000),
          fund: { id: "f", name: "Clean Water" },
          missionary: worker(null),
        },
      ],
      pledges: [
        pledgeRow("pc", worker("Cedar")),
        pledgeRow("pn", worker(null)),
      ],
      feedPreferences: null,
    };

    const snapshot = buildDonorPortalSnapshot(input);

    expect(
      snapshot.donations.map((g) => [
        g.id,
        g.designation.name,
        g.missionary?.name,
      ]),
    ).toEqual([
      ["cedar", "Cedar", "Cedar"],
      ["none", "Missionary support", "Missionary support"],
      ["fund", "Clean Water", "Clean Water"],
    ]);
    expect(
      snapshot.recurringGifts.map((g) => [
        g.id,
        g.designation.name,
        g.missionary?.name,
      ]),
    ).toEqual([
      ["pc", "Cedar", "Cedar"],
      ["pn", "Missionary support", "Missionary support"],
    ]);
  });
});

describe("donor portal model", () => {
  it("builds a self-service snapshot from owned donor data only", () => {
    const input = {
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "profile-1",
        email: "donor@example.com",
        first_name: "Ada",
        last_name: "Lovelace",
        full_name: "Ada Lovelace",
        display_name: null,
        phone: "+15555550100",
        avatar_url: null,
      },
      donor: {
        id: "donor-1",
        tenant_id: "tenant-1",
        profile_id: "profile-1",
        name: null,
        email: "donor@example.com",
        phone: null,
        mobile: null,
        preferred_contact: "email",
        avatar_url: null,
        location: null,
        status: "active",
        giving_preferences: { receiptDelivery: "email" },
        total_given: 25_000,
        first_gift_date: "2026-01-01",
        last_gift_date: "2026-05-01T00:00:00.000Z",
        last_gift_amount: 10_000,
        gift_count: 2,
        frequency: "monthly",
        joined_date: "2026-01-01",
        receipt_email_frequency: "monthly",
        default_update_frequency: "weekly",
        preferred_language: "en",
        do_not_contact: false,
        do_not_email: false,
        has_active_pledge: true,
        stripe_customer_configured: true,
      },
      donations: [
        {
          id: "donation-1",
          amount: 10_000,
          currency: "usd",
          status: "completed",
          donation_type: "recurring",
          payment_method: null,
          is_recurring: true,
          recurring_interval: "month",
          gift_date: "2026-05-01T00:00:00.000Z",
          created_at: "2026-05-01T00:00:00.000Z",
          completed_at: null,
          processed_at: null,
          stripe_payment_intent_id: "pi_123",
          stripe_charge_id: "ch_123",
          fund: null,
          missionary: {
            id: "missionary-1",
            worker_public_name: "The Millers",
            worker_public_profile: {
              photo_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
            },
            profile: {
              id: "missionary-profile-1",
              avatar_url: "https://example.com/avatar.png",
            },
          },
        },
        {
          id: "donation-2",
          amount: 15_000,
          currency: "usd",
          status: "processing",
          donation_type: "one_time",
          payment_method: "ACH",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-04-01T00:00:00.000Z",
          created_at: "2026-04-01T00:00:00.000Z",
          completed_at: null,
          processed_at: null,
          stripe_payment_intent_id: "pi_456",
          stripe_charge_id: null,
          fund: { id: "fund-1", name: "Clean Water" },
          missionary: null,
        },
      ],
      pledges: [
        {
          id: "pledge-1",
          amount: 10_000,
          currency: "usd",
          frequency: "monthly",
          status: "active",
          start_date: "2026-01-01",
          end_date: null,
          next_payment_date: "2026-06-01",
          next_charge_at: null,
          stripe_subscription_id: "sub_123",
          stripe_payment_method_id: "pm_123",
          payment_method: null,
          total_paid: 50_000,
          total_expected: 120_000,
          payments_completed: 5,
          payments_remaining: 7,
          fund: null,
          missionary: null,
        },
      ],
      feedPreferences: null,
    };

    const snapshot = buildDonorPortalSnapshot(input);

    expect(snapshot.profile.displayName).toBe("Ada Lovelace");
    expect(snapshot.summary.yearToDateCents).toBe(10_000);
    expect(snapshot.summary.receiptCount).toBe(1);
    expect(snapshot.summary.statementYears).toEqual([2026]);
    expect(snapshot.donations[0]).toMatchObject({
      id: "donation-1",
      amount: 100,
      status: "Paid",
      type: "Recurring",
      designation: {
        name: "The Millers",
        type: "missionary",
      },
    });
    expect("receiptUrl" in defined(snapshot.donations[0])).toBe(false);
    expect(snapshot.donations[1]?.status).toBe("Processing");
    expect(snapshot.donations.map((gift) => gift.method)).toEqual([
      "Saved payment method",
      "Bank account (ACH)",
    ]);
    // Who the gift supports and which fund it went to are separate facts.
    expect(snapshot.donations[0]).toMatchObject({
      missionary: {
        id: "missionary-1",
        name: "The Millers",
        avatarUrl: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
      },
      fund: null,
    });
    expect(snapshot.donations[1]).toMatchObject({
      missionary: null,
      fund: { id: "fund-1", name: "Clean Water" },
    });
    expect(snapshot.recurringGifts[0]).toMatchObject({
      missionary: null,
      fund: null,
    });
    expect(snapshot.recurringGifts[0]).toMatchObject({
      id: "pledge-1",
      paymentMethodLabel: "Saved payment method",
      stripeSubscriptionId: null,
    });
    expect(snapshot.paymentMethods[0]).toMatchObject({
      id: "stripe:pledge-1",
      source: "stripe_subscription",
      stripeManaged: true,
      recurringGiftIds: ["pledge-1"],
    });
    expect(JSON.stringify(snapshot)).not.toContain("sub_123");
  });

  it("B1: groups distinct Stripe-backed pledges separately by opaque pledge ID without colliding with offline pledges or exposing processor IDs", () => {
    const basePledge = {
      amount: 5000,
      currency: "usd",
      frequency: "monthly",
      status: "active",
      start_date: "2026-01-01",
      end_date: null,
      next_payment_date: "2026-06-01",
      next_charge_at: null,
      payment_method: "card",
      total_paid: 5000,
      total_expected: 60_000,
      payments_completed: 1,
      payments_remaining: 11,
      fund: null,
      missionary: null,
    };

    const snapshot = buildDonorPortalSnapshot({
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "profile-1",
        email: "donor@example.com",
        first_name: "Ada",
        last_name: "Lovelace",
        full_name: "Ada Lovelace",
        display_name: null,
        phone: null,
        avatar_url: null,
      },
      donor: {
        id: "donor-1",
        tenant_id: "tenant-1",
        name: "Ada Lovelace",
        email: "donor@example.com",
        phone: null,
        mobile: null,
        preferred_contact: "email",
        avatar_url: null,
        location: null,
        status: "active",
        giving_preferences: {},
        total_given: 0,
        first_gift_date: null,
        last_gift_date: null,
        last_gift_amount: null,
        gift_count: 0,
        frequency: null,
        joined_date: "2026-01-01",
        receipt_email_frequency: "monthly",
        default_update_frequency: null,
        preferred_language: "en",
        do_not_contact: false,
        do_not_email: false,
        has_active_pledge: true,
        stripe_customer_configured: true,
      },
      donations: [],
      pledges: [
        {
          ...basePledge,
          id: "pledge-stripe-1",
          has_stripe_subscription: true,
          stripe_subscription_id: "sub_secret_1",
        },
        {
          ...basePledge,
          id: "pledge-stripe-2",
          has_stripe_subscription: true,
        },
        {
          ...basePledge,
          id: "pledge-offline-1",
          has_stripe_subscription: false,
        },
      ],
      feedPreferences: null,
    });

    expect(snapshot.paymentMethods).toMatchObject([
      {
        id: "stripe:pledge-stripe-1",
        source: "stripe_subscription",
        stripeManaged: true,
        recurringGiftIds: ["pledge-stripe-1"],
      },
      {
        id: "stripe:pledge-stripe-2",
        source: "stripe_subscription",
        stripeManaged: true,
        recurringGiftIds: ["pledge-stripe-2"],
      },
      {
        id: "pledge:Card",
        source: "pledge",
        stripeManaged: false,
        recurringGiftIds: ["pledge-offline-1"],
      },
    ]);
    expect(
      snapshot.recurringGifts.every((g) => g.stripeSubscriptionId === null),
    ).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain("sub_secret_1");
  });

  it("trims whitespace-only donor name and email fallbacks to match donor_annual_activity", () => {
    const baseInput = {
      now: new Date("2026-05-15T00:00:00.000Z"),
      profile: {
        id: "profile-1",
        email: "   ",
        first_name: "  Ada  ",
        last_name: "   ",
        full_name: "  Ada Lovelace  ",
        display_name: "  \t ",
        phone: null,
        avatar_url: null,
      },
      donor: {
        id: "donor-1",
        tenant_id: "tenant-1",
        profile_id: "profile-1",
        name: "   ",
        email: "  ada@example.com  ",
        phone: null,
        mobile: null,
        preferred_contact: "email",
        avatar_url: null,
        location: null,
        status: "active",
        giving_preferences: {},
        total_given: 0,
        first_gift_date: null,
        last_gift_date: null,
        last_gift_amount: null,
        gift_count: 0,
        frequency: null,
        joined_date: "2026-01-01",
        receipt_email_frequency: "monthly",
        default_update_frequency: "weekly",
        preferred_language: "en",
        do_not_contact: false,
        do_not_email: false,
        has_active_pledge: false,
        stripe_customer_configured: false,
      },
      donations: [],
      pledges: [],
      feedPreferences: null,
    };

    const fullNameFallback = buildDonorPortalSnapshot(baseInput);
    expect(fullNameFallback.profile.displayName).toBe("Ada Lovelace");
    expect(fullNameFallback.profile.email).toBe("ada@example.com");

    const partsFallback = buildDonorPortalSnapshot({
      ...baseInput,
      profile: {
        ...baseInput.profile,
        full_name: "   ",
      },
      donor: {
        ...baseInput.donor,
        email: "   ",
      },
    });

    expect(partsFallback.profile.displayName).toBe("Ada");
    expect(partsFallback.profile.email).toBeNull();

    const defaultFallback = buildDonorPortalSnapshot({
      ...baseInput,
      profile: {
        ...baseInput.profile,
        full_name: "   ",
        first_name: "   ",
        last_name: "   ",
        email: "  \n ",
      },
      donor: {
        ...baseInput.donor,
        email: "   ",
      },
    });

    expect(defaultFallback.profile.displayName).toBe("Donor");
    expect(defaultFallback.profile.email).toBeNull();
  });
});
