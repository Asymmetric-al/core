import { assert, describe, expect, it } from "vitest";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonationRow,
  DonorPortalPledgeRow,
  DonorPostedGiftLine,
} from "../../../../../packages/api/src/donor-portal/model";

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
};

const intake = (
  overrides: Partial<DonorPortalDonationRow>,
): DonorPortalDonationRow => ({
  id: "g1",
  amount: 10_000,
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
  fund: null,
  missionary: null,
  intake_format: "line_based",
  staged_gift: { status: "posted" },
  ...overrides,
});

const postedLine = (
  overrides: Partial<DonorPostedGiftLine>,
): DonorPostedGiftLine => ({
  tenant_id: "t1",
  posted_gift_id: "pg1",
  donation_id: "g1",
  fund_id: "f-water",
  missionary_id: null,
  legal_entity_id: "le1",
  donor_id: "d1",
  gift_date: "2026-11-27",
  currency: "usd",
  effective_amount_cents: 10_000,
  recorded_outside_asym: false,
  is_anonymous: false,
  posted_at: "2026-11-28T00:00:00Z",
  fund_name: "Clean Water",
  worker_public_name: null,
  ...overrides,
});

const pledge = (
  overrides: Partial<DonorPortalPledgeRow>,
): DonorPortalPledgeRow => ({
  id: "r1",
  amount: 5000,
  currency: "usd",
  frequency: "monthly",
  status: "active",
  start_date: null,
  end_date: null,
  next_payment_date: null,
  next_charge_at: null,
  payment_method: null,
  total_paid: null,
  total_expected: null,
  payments_completed: null,
  payments_remaining: null,
  fund: null,
  missionary: null,
  ...overrides,
});

const snapshot = (input: {
  donations?: DonorPortalDonationRow[];
  postedGiftLines?: DonorPostedGiftLine[];
  pledges?: DonorPortalPledgeRow[];
}) =>
  buildDonorPortalSnapshot({
    profile,
    donor,
    donations: input.donations ?? [],
    pledges: input.pledges ?? [],
    feedPreferences: null,
    postedGiftLines: input.postedGiftLines,
    now: new Date("2026-11-27T12:00:00Z"),
  });

const onlyGift = (input: Parameters<typeof snapshot>[0]) => {
  const [gift, ...others] = snapshot(input).donations;

  assert.isDefined(gift);
  expect(others).toEqual([]);

  return gift;
};

describe("a gift with neither fund nor worker", () => {
  it("reads No designation for an intake, a gift posted without one, and a recurring gift, never a fund's name", () => {
    const outside = onlyGift({
      postedGiftLines: [
        postedLine({ donation_id: null, fund_id: null, fund_name: null }),
      ],
    });

    const legacy = onlyGift({
      donations: [intake({ intake_format: "legacy_header" })],
    });

    const [recurring] = snapshot({ pledges: [pledge({})] }).recurringGifts;
    assert.isDefined(recurring);

    for (const gift of [outside, legacy, recurring]) {
      expect(gift.designation).toEqual({
        id: null,
        name: "No designation",
        type: "general",
        avatarUrl: null,
      });
      expect(gift.fund).toBeNull();
    }
  });

  it("still names a fund whose own name cannot be shown as a designated fund", () => {
    expect(
      onlyGift({
        postedGiftLines: [postedLine({ donation_id: null, fund_name: null })],
      }).fund,
    ).toEqual({ id: "f-water", name: "Designated fund" });
  });
});

describe("a donor's own anonymity choice", () => {
  it("marks a posted gift given anonymously, whether it came through the site or was recorded by staff", () => {
    expect(
      onlyGift({
        donations: [intake({})],
        postedGiftLines: [postedLine({ is_anonymous: true })],
      }).isAnonymous,
    ).toBe(true);
    expect(
      onlyGift({
        postedGiftLines: [
          postedLine({ donation_id: null, is_anonymous: true }),
        ],
      }).isAnonymous,
    ).toBe(true);
  });

  it("makes no claim for a posted gift that is not anonymous, including one corrected to show the giver", () => {
    for (const donationId of ["g1", null]) {
      expect(
        onlyGift({
          donations: donationId ? [intake({})] : [],
          postedGiftLines: [
            postedLine({ donation_id: donationId, is_anonymous: false }),
          ],
        }),
      ).not.toHaveProperty("isAnonymous");
    }
  });

  it("makes no claim for a gift that is not posted yet", () => {
    expect(
      onlyGift({
        donations: [intake({ staged_gift: { status: "needs_review" } })],
      }),
    ).not.toHaveProperty("isAnonymous");
  });

  it("does not promise anonymity when only part of a gift is anonymous", () => {
    expect(
      onlyGift({
        donations: [intake({})],
        postedGiftLines: [
          postedLine({ is_anonymous: true, effective_amount_cents: 4000 }),
          postedLine({ is_anonymous: false, effective_amount_cents: 6000 }),
        ],
      }),
    ).not.toHaveProperty("isAnonymous");
  });
});
