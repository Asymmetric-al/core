import { describe, expect, it } from "vitest";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";

import type {
  DonorPortalDonationRow,
  DonorPostedGiftLine,
} from "../../../../../packages/api/src/donor-portal/model";

const STARTED = "2026-12-22T09:15:00.000Z";
const INTAKE_DAY = "2026-12-22";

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
  amount: 5000,
  currency: "usd",
  status: "completed",
  intake_format: "line_based",
  donation_type: null,
  payment_method: "card",
  is_recurring: false,
  recurring_interval: null,
  gift_date: INTAKE_DAY,
  created_at: STARTED,
  completed_at: null,
  processed_at: null,
  stripe_payment_intent_id: null,
  stripe_charge_id: null,
  fund: null,
  missionary: null,
  ...over,
});

const POSTED_LINE: DonorPostedGiftLine = {
  tenant_id: "t1",
  donor_id: "d1",
  donation_id: "g1",
  posted_gift_id: "pg1",
  legal_entity_id: "le1",
  fund_id: null,
  missionary_id: null,
  gift_date: "2026-12-21",
  currency: "usd",
  effective_amount_cents: 5000,
  recorded_outside_asym: false,
  is_anonymous: false,
  posted_at: "2026-12-21T00:00:00Z",
};

function giftOf(
  over: Partial<DonorPortalDonationRow>,
  postedGiftLines: DonorPostedGiftLine[] = [],
) {
  const [gift] = buildDonorPortalSnapshot({
    profile: {
      id: "p1",
      email: "giver@example.test",
      first_name: "Pat",
      last_name: "Giver",
      full_name: null,
      display_name: null,
      phone: null,
      avatar_url: null,
    },
    donor,
    donations: [row(over)],
    pledges: [],
    postedGiftLines,
    feedPreferences: null,
    now: new Date("2026-12-23T12:00:00Z"),
  }).donations;

  if (!gift) {
    throw new Error("The donor sees no gift.");
  }

  return gift;
}

describe("AL-2671 FR-77: a donor's gift that was never paid shows the day it was started, under that name", () => {
  it.each([["processing"], ["failed"]])(
    "%s: the date is the moment it was started and says so (red: the intake day as the gift's date)",
    (status) => {
      expect(giftOf({ status, lines: [] })).toMatchObject({
        date: STARTED,
        dateKind: "started",
      });
    },
  );

  it.each([
    ["Paid", { staged_gift: { status: "posted" }, gift_date: "2026-12-21" }],
    [
      "Received",
      { staged_gift: { status: "needs_review" }, gift_date: "2026-12-21" },
    ],
  ])(
    "%s: the gift's own date, with no claim about when it was started",
    (status, over) => {
      const gift = giftOf(over);

      expect(gift.status).toBe(status);
      expect(gift.date).toBe("2026-12-21");
      expect(gift).not.toHaveProperty("dateKind");
    },
  );

  it.each([
    ["received", "Received"],
    ["needs_review", "Received"],
    ["ready_to_post", "Received"],
    ["refunded", "Refunded"],
    ["voided", "Reversed"],
  ])(
    "A-5: a paid gift (%s) that nobody has dated yet keeps its stored day and says it was started then, whatever instant the intake has",
    (staged, status) => {
      expect(
        giftOf({
          staged_gift: { status: staged, gift_date: null },
          gift_date: "2027-01-01",
          created_at: "2026-12-31T23:30:00.000Z",
        }),
      ).toMatchObject({
        status,
        date: "2027-01-01",
        dateKind: "started",
        statementYear: null,
      });
    },
  );

  it.each([
    [
      "dated by the organization",
      { status: "needs_review", gift_date: "2026-12-21" },
    ],
    [
      "posted before staged gifts were dated",
      { status: "posted", gift_date: null },
    ],
    ["read from a database that does not say", { status: "needs_review" }],
  ])("A-5: a paid gift %s keeps its own date", (_name, staged_gift) => {
    const gift = giftOf({ staged_gift, gift_date: "2026-12-21" });

    expect(gift.date).toBe("2026-12-21");
    expect(gift).not.toHaveProperty("dateKind");
  });

  it.each(["refunded", "voided"])(
    "A-5: a gift in the books keeps its own date, also when its staged gift (%s) was never dated",
    (status) => {
      const undated = {
        staged_gift: { status, gift_date: null },
        gift_date: "2026-12-21",
      };

      expect(giftOf(undated)).toMatchObject({ dateKind: "started" });

      const posted = giftOf(undated, [POSTED_LINE]);

      expect(posted.date).toBe("2026-12-21");
      expect(posted).not.toHaveProperty("dateKind");
    },
  );

  it("a failed gift in the older format keeps the date it had", () => {
    const gift = giftOf({ status: "failed", intake_format: "legacy_header" });

    expect(gift.date).toBe(INTAKE_DAY);
    expect(gift).not.toHaveProperty("dateKind");
  });

  it("a gift with no date borrows only the day it was started, and says so, never 1970", () => {
    expect(
      giftOf({
        intake_format: "legacy_header",
        gift_date: null,
        completed_at: "2026-12-24T00:00:00.000Z",
      }),
    ).toMatchObject({ date: STARTED, dateKind: "started" });
    expect(
      giftOf({
        intake_format: "legacy_header",
        gift_date: null,
        created_at: null,
      }).date,
    ).toBe("");
  });

  it("a donor's gift under review carries no staff-only state, reason or dispute", () => {
    const gift = giftOf({ staged_gift: { status: "needs_review" } });

    for (const key of [
      "postingState",
      "receiptDue",
      "giftDatePending",
      "dispute",
      "reviewReason",
    ]) {
      expect(gift).not.toHaveProperty(key);
    }

    expect(JSON.stringify(gift)).not.toMatch(/review|dispute|staged/i);
  });
});
