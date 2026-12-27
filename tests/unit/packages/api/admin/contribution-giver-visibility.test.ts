import { describe, expect, it } from "vitest";

import {
  contributionGiverColumnsSchema,
  contributionGiverFromColumns,
} from "../../../../../packages/api/src/admin/contribution-shared/giver-visibility";
import {
  buildSharedContributionRowFields,
  UNKNOWN_GIVER_NAME,
  WITHHELD_GIVER_NAME,
} from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./contribution-giver-fixture";

describe("contributionGiverFromColumns", () => {
  it("reads a shown giver with a trimmed intake contact", () => {
    expect(
      contributionGiverFromColumns({
        is_anonymous: false,
        giver_withheld: false,
        pledge_linked: true,
        intake_first_name: "  Ruth ",
        intake_last_name: "Okafor",
        intake_email: " ruth@example.org ",
      }),
    ).toEqual({
      isAnonymous: false,
      withheld: false,
      pledgeLinked: true,
      intakeContact: {
        firstName: "Ruth",
        lastName: "Okafor",
        email: "ruth@example.org",
      },
    });
  });

  it("drops the intake contact of a withheld giver even if a row carries one", () => {
    expect(
      contributionGiverFromColumns({
        is_anonymous: true,
        giver_withheld: true,
        pledge_linked: false,
        intake_first_name: "Ruth",
        intake_last_name: "Okafor",
        intake_email: "ruth@example.org",
      }),
    ).toEqual({
      isAnonymous: true,
      withheld: true,
      pledgeLinked: false,
      intakeContact: null,
    });
  });

  it("refuses a row whose giver columns are not what the reader answers", () => {
    for (const row of [
      { giver_withheld: "false" },
      { is_anonymous: 0 },
      { intake_email: 42 },
    ]) {
      expect(contributionGiverColumnsSchema.safeParse(row).success).toBe(false);
    }
  });

  it("reads a row that does not say the giver is shown as withheld and anonymous", () => {
    for (const row of [{}, { giver_withheld: null, is_anonymous: null }]) {
      expect(contributionGiverFromColumns(row)).toEqual({
        isAnonymous: true,
        withheld: true,
        pledgeLinked: false,
        intakeContact: null,
      });
    }
  });

  it("answers no intake contact when the intake holds only blanks", () => {
    expect(
      contributionGiverFromColumns({
        is_anonymous: false,
        giver_withheld: false,
        intake_first_name: " ",
        intake_last_name: null,
        intake_email: "",
      }).intakeContact,
    ).toBeNull();
  });
});

const donation = {
  id: "donation-1",
  donor_id: "donor-1",
  missionary_id: null,
  fund_id: "fund-1",
  amount: 12_345,
  currency: "usd",
  status: "completed",
  gift_date: "2026-12-01",
  refund_amount: 0,
  refunded_at: null,
  created_at: "2026-12-01T10:00:00.000Z",
  updated_at: "2026-12-01T10:00:00.000Z",
};

const donor = {
  id: "donor-1",
  name: "Grace Mbeki",
  email: "grace@example.org",
};

describe("buildSharedContributionRowFields with the reader's giver", () => {
  it("names nobody and carries no donor id for a withheld giver", () => {
    const shared = buildSharedContributionRowFields({
      donation,
      donor,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      giver: shownGiver({ isAnonymous: true, withheld: true }),
    });

    expect(shared.donorId).toBeNull();
    expect(shared.donorName).toBe(WITHHELD_GIVER_NAME);
    expect(shared.amountCents).toBe(12_345);
  });

  it("names a gift with no donor record from its intake contact", () => {
    const shared = buildSharedContributionRowFields({
      donation: { ...donation, donor_id: null },
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      giver: shownGiver({
        intakeContact: {
          firstName: "Ruth",
          lastName: "Okafor",
          email: "ruth@example.org",
        },
      }),
    });

    expect(shared.donorId).toBeNull();
    expect(shared.donorName).toBe("Ruth Okafor");
  });

  it("calls a gift with no donor record and an empty intake unknown, not anonymous", () => {
    const shared = buildSharedContributionRowFields({
      donation: { ...donation, donor_id: null },
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      giver: shownGiver(),
    });

    expect(shared.donorName).toBe(UNKNOWN_GIVER_NAME);
    expect(shared.donorName).not.toBe(WITHHELD_GIVER_NAME);
  });

  it("names the giver of an anonymous gift to a reader it is shown to", () => {
    const shared = buildSharedContributionRowFields({
      donation,
      donor,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      giver: shownGiver({ isAnonymous: true }),
    });

    expect(shared.donorId).toBe("donor-1");
    expect(shared.donorName).toBe("Grace Mbeki");
  });

  it("keeps a recurring agreement link whose id is withheld with the giver", () => {
    const shared = buildSharedContributionRowFields({
      donation: { ...donation, pledge_id: null },
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      giver: shownGiver({
        isAnonymous: true,
        withheld: true,
        pledgeLinked: true,
      }),
    });

    expect(shared.recurringLinkState).toBe("agreement_linked");
  });
});

describe("buildContributionGridRow with a withheld giver", () => {
  it("carries no field of the donor the caller loaded, and keeps the money", () => {
    const row = buildContributionGridRow({
      donation: {
        ...donation,
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: null,
        campaign_id: null,
        pledge_id: null,
        processed_at: null,
        completed_at: null,
        failed_at: null,
        error_code: null,
        error_message: null,
        stripe_charge_id: null,
        source: "online",
      },
      donor: {
        id: "donor-1",
        name: "Grace Mbeki",
        email: "grace@example.org",
        phone: "+1 555 0100",
        type: "Individual",
        location: "Lagos",
        organization: "Mbeki Trust",
        notes: "Prefers phone calls",
      },
      profile: { display_name: "Grace M", email: "login@example.org" },
      giver: shownGiver({ isAnonymous: true, withheld: true }),
      fund: { id: "fund-1", name: "General Fund" },
      missionary: null,
    });

    expect(row).toMatchObject({
      donorId: null,
      donorName: WITHHELD_GIVER_NAME,
      donorEmail: "",
      isAnonymous: true,
      giverWithheld: true,
      amount: 12_345,
    });

    const text = JSON.stringify(row);

    for (const secret of [
      "donor-1",
      "Grace",
      "Mbeki",
      "grace@example.org",
      "login@example.org",
      "555 0100",
      "Lagos",
      "Prefers phone calls",
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
