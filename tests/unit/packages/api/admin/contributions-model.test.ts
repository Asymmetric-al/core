import { describe, expect, it } from "vitest";

import {
  buildSharedContributionRowFields,
  normalizeSharedPaymentStatus,
} from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import {
  buildContributionGridRow,
  normalizeContributionGridStatus,
} from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./contribution-giver-fixture";
import { expandContributionStatusFilters } from "../../../../../packages/api/src/admin/contributions/service";
import { SETTLED_DONATION_STATUSES } from "../../../../../packages/api/src/reads/settled-donation-statuses";

describe("api/admin/contributions/model", () => {
  it("classifies settled and unknown payment statuses consistently", () => {
    for (const settledStatus of SETTLED_DONATION_STATUSES) {
      expect(normalizeContributionGridStatus(settledStatus)).toBe("completed");
      expect(normalizeSharedPaymentStatus(settledStatus)).toBe("completed");
    }

    for (const unknownStatus of [null, undefined, "unexpected_status"]) {
      expect(normalizeContributionGridStatus(unknownStatus)).toBe("pending");
      expect(normalizeSharedPaymentStatus(unknownStatus)).toBe("pending");
    }

    for (const passthroughStatus of ["failed", "refunded"] as const) {
      expect(normalizeContributionGridStatus(passthroughStatus)).toBe(
        passthroughStatus,
      );
      expect(normalizeSharedPaymentStatus(passthroughStatus)).toBe(
        passthroughStatus,
      );
    }
  });

  it("canonicalizes casing and whitespace variants before classification", () => {
    for (const settledVariant of ["Succeeded", "SUCCESS", " completed "]) {
      expect(normalizeContributionGridStatus(settledVariant)).toBe("completed");
      expect(normalizeSharedPaymentStatus(settledVariant)).toBe("completed");
    }

    for (const processingVariant of [
      "Processing",
      " processing ",
      "PROCESSING",
    ]) {
      expect(normalizeContributionGridStatus(processingVariant)).toBe(
        "processing",
      );
      // The shared contract has no processing state; it stays unsettled.
      expect(normalizeSharedPaymentStatus(processingVariant)).toBe("pending");
    }

    expect(normalizeContributionGridStatus("FAILED")).toBe("failed");
    expect(normalizeSharedPaymentStatus(" Refunded ")).toBe("refunded");
  });

  it("expands the completed status filter to every settled alias", () => {
    expect(expandContributionStatusFilters(["completed"])).toEqual([
      ...SETTLED_DONATION_STATUSES,
    ]);
    expect(expandContributionStatusFilters(["pending"])).toEqual([
      "pending",
      "processing",
    ]);
    // Combined filters dedupe raw statuses shared between expansions.
    expect(
      expandContributionStatusFilters(["completed", "pending", "failed"]),
    ).toEqual([
      ...SETTLED_DONATION_STATUSES,
      "pending",
      "processing",
      "failed",
    ]);
  });

  it("builds a UI-safe contribution row with nonprofit admin fields", () => {
    const row = buildContributionGridRow({
      giver: shownGiver(),
      donation: {
        id: "donation-1",
        donor_id: "donor-1",
        missionary_id: "missionary-1",
        fund_id: "fund-1",
        amount: 250,
        currency: "usd",
        status: "processing",
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: "Large offline follow-up required",
        stripe_payment_intent_id: "pi_123",
        gift_date: "2026-04-08",
        campaign_id: "campaign-1",
        pledge_id: null,
        processed_at: null,
        completed_at: null,
        failed_at: null,
        error_code: null,
        error_message: null,
        stripe_charge_id: "ch_123",
        refunded_at: null,
        refund_amount: 0,
        source: "direct",
        created_at: "2026-04-08T10:00:00.000Z",
        updated_at: "2026-04-08T12:00:00.000Z",
      },
      donor: {
        id: "donor-1",
        name: "Alice Johnson",
        email: "alice@example.com",
        phone: "+1 555-0000",
        type: "foundation",
        location: "San Francisco, CA",
        organization: "Alice Foundation",
        notes: "VIP partner",
      },
      profile: {
        display_name: "Alice J.",
        email: "alice-login@example.com",
      },
      fund: {
        id: "fund-1",
        name: "Clean Water Initiative",
      },
      missionary: {
        id: "missionary-1",
        display_name: "John Martinez",
      },
    });

    expect(row.id).toBe("donation-1");
    expect(row.donorName).toBe("Alice Johnson");
    // Processing stays distinct from pending: delayed-notification rails
    // (e.g. ACH) must never be collapsed toward a more final-looking state.
    expect(row.status).toBe("processing");
    expect(row.type).toBe("One-time");
    expect(row.paymentMethod).toBe("Credit Card");
    expect(row.source).toBe("Online");
    expect(row.receiptStatus).toBe("pending");
    expect(row.amountGross).toBe(250);
    expect(row.fundName).toBe("Clean Water Initiative");
    expect(row.missionaryName).toBe("John Martinez");
    expect(row.donorType).toBe("foundation");
    expect(row.organizationName).toBe("Alice Foundation");
    expect(row.donorEmail).toBe("alice@example.com");
  });

  it("answers donorAvatar null: a staff session cannot read a login's avatar, and the list falls back to initials (AL-2681 Q3 second ruling)", () => {
    const profileWithAvatar = {
      display_name: "Directory Name",
      email: "login@example.com",
      avatar_url: "https://example.com/avatar.png",
    };

    const row = buildContributionGridRow({
      giver: shownGiver(),
      donation: {
        id: "donation-3",
        donor_id: "donor-3",
        missionary_id: null,
        fund_id: null,
        amount: 100,
        currency: "usd",
        status: "completed",
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: null,
        gift_date: "2026-04-08",
        campaign_id: null,
        pledge_id: null,
        processed_at: null,
        completed_at: null,
        failed_at: null,
        error_code: null,
        error_message: null,
        stripe_charge_id: null,
        refunded_at: null,
        refund_amount: 0,
        source: "direct",
        created_at: "2026-04-08T10:00:00.000Z",
        updated_at: "2026-04-08T12:00:00.000Z",
      },
      donor: {
        id: "donor-3",
        name: null,
        email: null,
        phone: null,
        type: null,
        location: null,
        organization: null,
        notes: null,
      },
      profile: profileWithAvatar,
      fund: null,
      missionary: null,
    });

    expect(row).toHaveProperty("donorAvatar", null);
    expect(row.donorName).toBe("Directory Name");
    expect(row.donorEmail).toBe("login@example.com");
  });

  it("falls back gracefully for anonymous and sparse rows", () => {
    const row = buildContributionGridRow({
      giver: shownGiver({ isAnonymous: true, withheld: true }),
      donation: {
        id: "donation-2",
        donor_id: null,
        missionary_id: null,
        fund_id: null,
        amount: 75,
        currency: "usd",
        status: "failed",
        donation_type: null,
        payment_method: null,
        is_recurring: null,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: null,
        gift_date: "2026-04-01",
        campaign_id: null,
        pledge_id: null,
        processed_at: null,
        completed_at: null,
        failed_at: "2026-04-01T11:00:00.000Z",
        error_code: "card_declined",
        error_message: "Card declined",
        stripe_charge_id: null,
        refunded_at: null,
        refund_amount: 0,
        source: "import",
        created_at: "2026-04-01T10:00:00.000Z",
        updated_at: "2026-04-01T10:00:00.000Z",
      },
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
    });

    expect(row.donorName).toBe("Anonymous");
    expect(row.donorEmail).toBe("");
    expect(row.type).toBe("One-time");
    expect(row.paymentMethod).toBe("Other");
    expect(row.source).toBe("Import");
    expect(row.fundName).toBe("General Fund");
    expect(row.receiptStatus).toBe("pending");
    // Only a processor reference counts as a transaction ID; the internal
    // donation id must never stand in for one.
    expect(row.transactionId).toBeNull();
    expect(row.processorTransactionId).toBeNull();
  });

  it("embeds the shared contribution row contract and mirrors overlapping fields", () => {
    const donation = {
      id: "donation-3",
      donor_id: "donor-1",
      missionary_id: "missionary-1",
      fund_id: "fund-1",
      amount: 50_000,
      currency: "usd",
      status: "completed",
      donation_type: "one_time",
      payment_method: "card",
      is_recurring: false,
      recurring_interval: null,
      notes: null,
      stripe_payment_intent_id: "pi_900",
      gift_date: "2026-05-01",
      campaign_id: null,
      pledge_id: null,
      processed_at: null,
      completed_at: "2026-05-01T09:00:00.000Z",
      failed_at: null,
      error_code: null,
      error_message: null,
      stripe_charge_id: "ch_900",
      refunded_at: null,
      refund_amount: 5000,
      source: "online",
      created_at: "2026-05-01T08:00:00.000Z",
      updated_at: "2026-05-01T08:30:00.000Z",
    };

    const donor = {
      id: "donor-1",
      name: "Alice Johnson",
      email: "alice@example.com",
      phone: null,
      type: null,
      location: null,
      organization: null,
      notes: null,
    };

    const fund = { id: "fund-1", name: "Clean Water Initiative" };
    const missionary = { id: "missionary-1", display_name: "John Martinez" };

    const stagedGift = {
      id: "staged-1",
      status: "posted",
      review_reason: null,
      receipt_status: "sent",
      crm_post_status: "posted",
    };

    const corrections = [{ status: "pending" }];

    const row = buildContributionGridRow({
      giver: shownGiver(),
      donation,
      donor,
      profile: null,
      fund,
      missionary,
      stagedGift,
      corrections,
    });

    expect(row.shared).toEqual(
      buildSharedContributionRowFields({
        donation,
        donor,
        profile: null,
        fund,
        missionary,
        stagedGift,
        corrections,
      }),
    );

    expect(row.amount).toBe(row.shared.amountCents);
    expect(row.date).toBe(row.shared.giftDate);
    expect(row.status).toBe(row.shared.paymentStatus);
    expect(row.receiptStatus).toBe(row.shared.receiptStatus);
    expect(row.crmPostStatus).toBe(row.shared.crmPostStatus);
    expect(row.fundName).toBe(row.shared.designationSummary.fundName);
    expect(row.donorName).toBe(row.shared.donorName);
    expect(row.shared.refundState).toBe("partial_refund");
    expect(row.shared.correctionState).toBe("pending");
  });

  it("preserves the original charged amount in amountGross for posted rows marked net of refunds", () => {
    const donation = {
      id: "donation-posted",
      donor_id: "donor-1",
      missionary_id: null,
      fund_id: "fund-1",
      amount: 6500,
      currency: "usd",
      status: "completed",
      donation_type: "one_time",
      payment_method: "card",
      is_recurring: false,
      recurring_interval: null,
      notes: null,
      stripe_payment_intent_id: "pi_posted",
      gift_date: "2026-05-01",
      campaign_id: null,
      pledge_id: null,
      processed_at: null,
      completed_at: "2026-05-01T09:00:00.000Z",
      failed_at: null,
      error_code: null,
      error_message: null,
      stripe_charge_id: "ch_posted",
      refunded_at: "2026-05-02T09:00:00.000Z",
      refund_amount: 1500,
      source: "online",
      intake_format: "line_based",
      created_at: "2026-05-01T08:00:00.000Z",
      updated_at: "2026-05-02T09:00:00.000Z",
    };

    const row = buildContributionGridRow({
      giver: shownGiver(),
      donation,
      donor: null,
      profile: null,
      fund: { id: "fund-1", name: "Clean Water Initiative" },
      missionary: null,
      stagedGift: {
        id: "staged-posted",
        status: "posted",
        review_reason: null,
        receipt_status: "sent",
        crm_post_status: "posted",
      },
      refundBasis: { originalAmountCents: 10_000 },
      amountNetOfRefunds: true,
    });

    expect(row.amount).toBe(6500);
    expect(row.amountGross).toBe(10_000);
    expect(row.shared.amountNetOfRefunds).toBe(true);
    expect(row.shared.refundState).toBe("partial_refund");
    expect(row.shared.refundedAmountCents).toBe(1500);
  });
});
