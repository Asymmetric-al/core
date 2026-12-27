import { describe, expect, it } from "vitest";

import { buildMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import { buildMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/model";
import { committedAmount } from "../../../../../packages/api/src/missionary-portal/monthly-support";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";

const committed = (...monthly: { currency: string; cents: number }[]) =>
  committedAmount({
    ...NO_MONTHLY_SUPPORT,
    current: { giver_count: monthly.length, monthly },
  });

const UNAVAILABLE = { recurringMonthlyCents: null, recurringCurrency: null };

const input = {
  profile: {
    id: "profile",
    email: null,
    first_name: null,
    last_name: null,
    full_name: null,
    display_name: null,
    phone: null,
    avatar_url: null,
  },
  missionary: {
    id: "missionary",
    tenant_id: "tenant",
    profile_id: "profile",
    bio: null,
    mission_field: null,
    funding_goal: 100_000,
    current_funding: 50_000,
    tagline: null,
    location: null,
    phone: null,
    timezone: null,
    region: null,
    cover_url: null,
    social_links: null,
  },
  donors: [],
  giftHistoryComplete: true,
  tasks: [],
  posts: [],
};

describe("missionary currency projections", () => {
  it("keeps known gift currencies and contains unqualified funding rollups", () => {
    const snapshot = buildMissionaryPortalSnapshot({
      ...input,
      donations: [
        {
          id: "gift",
          donor_id: null,
          amount: 1000,
          currency: "jpy",
          status: "completed",
          donation_type: "one_time",
          is_recurring: false,
          gift_date: "2026-11-01",
          created_at: null,
        },
      ],
      monthlySupport: {
        ...NO_MONTHLY_SUPPORT,
        current: {
          giver_count: 1,
          monthly: [{ currency: "jpy", cents: 1000 }],
        },
      },
    });

    expect(snapshot.recentGifts?.[0]).toMatchObject({
      amountCents: 1000,
      currency: "JPY",
    });
    expect(snapshot.support).toMatchObject({
      goalCents: null,
      raisedCents: null,
      percentFunded: null,
      recurringMonthlyCents: 1000,
      recurringCurrency: "JPY",
      monthlyPartnerCount: 1,
    });
  });

  it("never sums unlike or missing commitment currencies", () => {
    expect(
      committed(
        { currency: "jpy", cents: 1000 },
        { currency: "usd", cents: 1000 },
      ),
    ).toEqual(UNAVAILABLE);
    expect(committed()).toEqual(UNAVAILABLE);
    expect(committed({ currency: "", cents: 1000 })).toEqual(UNAVAILABLE);
    expect(committed({ currency: "zzz", cents: 1000 })).toEqual(UNAVAILABLE);
    expect(committed({ currency: "usd", cents: 2000 })).toEqual({
      recurringMonthlyCents: 2000,
      recurringCurrency: "USD",
    });
  });

  it("shows no amount rather than one a number cannot hold exactly", () => {
    const cents = Number.MAX_SAFE_INTEGER;
    expect(committed({ currency: "usd", cents })).toMatchObject({
      recurringMonthlyCents: cents,
    });
    expect(committed({ currency: "usd", cents: cents + 1 })).toEqual(
      UNAVAILABLE,
    );
  });

  it("preserves unknown gifts as unknown instead of defaulting to USD", () => {
    const snapshot = buildMissionaryPortalSnapshot({
      ...input,
      monthlySupport: NO_MONTHLY_SUPPORT,
      donations: [
        {
          id: "gift",
          donor_id: null,
          amount: 1000,
          currency: null,
          status: "completed",
          donation_type: "one_time",
          is_recurring: false,
          gift_date: "2026-11-01",
          created_at: null,
        },
      ],
    });

    expect(snapshot.recentGifts?.[0]?.currency).toBeNull();
  });

  it("does not label donor lifetime, last-gift or activity scalars as money", () => {
    const [donor] = buildMissionaryDonorRows({
      workerId: "worker",
      monthlyDonorIds: [],
      donors: [
        {
          id: "partner",
          ministry_assignment_id: "worker",
          total_given: 50_000,
          last_gift_amount: 1000,
          giving_preferences: { defaultAnonymousToRecipient: false },
          named_to_worker: true,
          donor_is_restricted_party: false,
        },
      ],
      activities: [],
      pledges: [
        {
          id: "pledge",
          donor_id: "partner",
          amount: 1234,
          currency: "BHD",
          created_at: "2026-11-01",
          total_paid: 1234,
          total_expected: 2468,
        },
      ],
    });

    expect(donor).toMatchObject({ total_given: null, last_gift_amount: null });
    expect(donor?.recurring_donations[0]).toMatchObject({
      amount: 1234,
      currency: "BHD",
    });
  });
});
