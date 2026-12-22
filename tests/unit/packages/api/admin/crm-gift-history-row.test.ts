import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { describe, expect, it } from "vitest";

import {
  buildContributionActionAvailability,
  LEGACY_REFUND_RETIRED_REASON,
} from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { isInlineContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import { buildSharedContributionRowFields } from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./contribution-giver-fixture";
import { buildCrmGiftHistoryRow } from "../../../../../packages/api/src/admin/crm/detail/gift-history";

const donation = {
  id: "donation-1",
  donor_id: "donor-1",
  missionary_id: "missionary-1",
  fund_id: "fund-1",
  amount: 25_000,
  currency: "usd",
  status: "completed",
  gift_date: "2026-04-08",
  refund_amount: 0,
  refunded_at: null,
  created_at: "2026-04-08T10:00:00.000Z",
  updated_at: "2026-04-08T12:00:00.000Z",
};

const donor = {
  id: "donor-1",
  name: "Alice Johnson",
  email: "alice@example.com",
};

const fund = { id: "fund-1", name: "Clean Water Initiative" };
const missionary = { id: "missionary-1", display_name: "John Martinez" };

const stagedGift = {
  id: "staged-1",
  status: "posted",
  receipt_status: "sent",
  crm_post_status: "posted",
};

const FULL_CAPABILITIES = [
  "contributions.view_detail",
  "contributions.request_corrections",
  "contributions.apply_corrections",
  "contributions.manage_receipts",
  "contributions.run_refunds",
  "contributions.use_provider_actions",
];

/**
 * Contribution detail built from the same gift the CRM row uses, so parity
 * assertions compare real derivations on both sides (#270).
 */
function buildDetailForParity(provider: {
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
}) {
  return buildContributionDetail({
    donation: {
      id: donation.id,
      tenantId: "tenant-1",
      donorId: donation.donor_id,
      missionaryId: donation.missionary_id,
      fundId: donation.fund_id,
      amount: donation.amount,
      currency: donation.currency,
      status: donation.status,
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: provider.stripePaymentIntentId,
      stripeChargeId: provider.stripeChargeId,
      giftDate: donation.gift_date,
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: null,
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: donation.refunded_at,
      refundAmount: donation.refund_amount,
      source: "online",
      createdAt: donation.created_at,
      updatedAt: donation.updated_at,
    },
    donor: {
      id: donor.id,
      profileId: null,
      name: donor.name,
      email: donor.email,
      phone: null,
      location: null,
      organization: null,
    },
    fund,
    missionary: { id: missionary.id, name: missionary.display_name },
    stagedGift: {
      id: stagedGift.id,
      status: stagedGift.status,
      receiptStatus: stagedGift.receipt_status,
      crmPostStatus: stagedGift.crm_post_status,
      reviewReason: null,
      twentyRecordId: null,
    },
  });
}

describe("admin/crm/detail/gift-history", () => {
  it("adapter-maps CRM gift history rows onto the shared row contract", () => {
    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: "twenty-1" },
      corrections: [{ status: "applied" }],
      viewerCapabilities: ["contributions.use_provider_actions"],
    });

    expect(row.shared).toEqual(
      buildSharedContributionRowFields({
        donation,
        donor,
        profile: null,
        fund,
        missionary,
        stagedGift,
        corrections: [{ status: "applied" }],
      }),
    );

    expect(row.donationId).toBe("donation-1");
    expect(row.id).toBe("donation-1");
    expect(row.amountCents).toBe(row.shared.amountCents);
    expect(row.currencyCode).toBe(row.shared.currencyCode);
    expect(row.giftDate).toBe(row.shared.giftDate);
    expect(row.paymentStatus).toBe(row.shared.paymentStatus);
    expect(row.receiptStatus).toBe(row.shared.receiptStatus);
    expect(row.crmPostStatus).toBe(row.shared.crmPostStatus);
    expect(row.fundName).toBe(row.shared.designationSummary.fundName);
    expect(row.missionaryName).toBe(
      row.shared.designationSummary.missionaryName,
    );

    expect(row.stagedGiftId).toBe("staged-1");
    expect(row.twentyRecordId).toBe("twenty-1");
  });

  it("uses gift_date and General Fund fallback like the Hub does", () => {
    const row = buildCrmGiftHistoryRow({
      donation: { ...donation, fund_id: null, gift_date: null },
      donor,
      fund: null,
      missionary: null,
      stagedGift: null,
      corrections: [],
    });

    expect(row.giftDate).toBe(donation.created_at);
    expect(row.fundName).toBe("General Fund");
    expect(row.stagedGiftId).toBeNull();
  });

  it("derives split-gift summaries from the same designation set as the Hub", () => {
    const designationSet = {
      lines: [
        {
          id: "alloc-1",
          amountCents: 10_000,
          currencyCode: "USD",
          fundId: "fund-1",
          fundName: "Clean Water Initiative",
          fundType: "project" as const,
          missionaryId: null,
          missionaryName: null,
          memo: null,
          restriction: null,
          correctionState: "none" as const,
        },
        {
          id: "alloc-2",
          amountCents: 15_000,
          currencyCode: "USD",
          fundId: "fund-2",
          fundName: "Martinez Family Support",
          fundType: "missionary" as const,
          missionaryId: "missionary-1",
          missionaryName: "John Martinez",
          memo: null,
          restriction: null,
          correctionState: "none" as const,
        },
      ],
      totalAmountCents: 25_000,
      reconcilesToGiftAmount: true,
      issues: [],
    };

    const crmRow = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: null },
      designationSet,
    });

    const hubRow = buildContributionGridRow({
      giver: shownGiver(),
      donation: {
        ...donation,
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: "pi_1",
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
        ...donor,
        phone: null,
        type: null,
        location: null,
        organization: null,
        notes: null,
      },
      profile: null,
      fund,
      missionary,
      stagedGift: {
        ...stagedGift,
        review_reason: null,
      },
      designationSet,
    });

    expect(crmRow.shared.designationSummary).toEqual({
      fundId: null,
      fundName: "2 designations",
      missionaryId: null,
      missionaryName: null,
      lineCount: 2,
    });
    expect(crmRow.shared.designationSummary).toEqual(
      hubRow.shared.designationSummary,
    );
  });

  it("produces the identical shared fields the Contributions Hub row produces", () => {
    const corrections = [{ status: "pending" }];

    const crmRow = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: null },
      corrections,
    });

    const hubRow = buildContributionGridRow({
      giver: shownGiver(),
      donation: {
        ...donation,
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: "pi_1",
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
        ...donor,
        phone: null,
        type: null,
        location: null,
        organization: null,
        notes: null,
      },
      profile: null,
      fund,
      missionary,
      stagedGift: {
        ...stagedGift,
        review_reason: null,
      },
      corrections,
    });

    expect(crmRow.shared).toEqual(hubRow.shared);
  });

  it("exposes inline actions with detail-identical blocked reasons (#270)", () => {
    const failedStagedGift = {
      ...stagedGift,
      status: "failed",
      crm_post_status: "failed",
      twenty_record_id: "twenty-history-1",
    };

    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: failedStagedGift,
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
      viewerCapabilities: [
        "contributions.view_detail",
        "contributions.request_corrections",
        "contributions.apply_corrections",
        "contributions.manage_receipts",
        "contributions.run_refunds",
        "contributions.use_provider_actions",
      ],
    });

    // The detail surface derives availability from the same shared inputs;
    // every overlapping entry must match exactly.
    const detailAvailability = buildContributionActionAvailability({
      stagedGift: {
        id: failedStagedGift.id,
        status: failedStagedGift.status,
        receiptStatus: failedStagedGift.receipt_status,
      },
      paymentStatus: donation.status,
      refund: {
        amountCents: row.shared.amountCents,
        refundedAmountCents: row.shared.refundedAmountCents,
        hasProviderCharge: true,
      },
    });

    for (const detailEntry of detailAvailability.filter((candidate) =>
      isInlineContributionActionType(candidate.actionType),
    )) {
      expect(
        defined(row.inlineActions).entries.find(
          (entry) => entry.actionType === detailEntry.actionType,
        ),
      ).toEqual(detailEntry);
    }

    expect(defined(row.inlineActions).nextBestActionType).toBeNull();
    expect(
      defined(row.inlineActions).entries.find(
        (entry) => entry.actionType === "resend_receipt",
      ),
    ).toMatchObject({
      available: false,
      blockedReason: "Receipts cannot be sent for gifts in the older format.",
    });

    const approval = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "approve_staged_gift",
    );

    expect(approval).toMatchObject({ available: false });
    expect(approval).toHaveProperty(
      "blockedReason",
      expect.stringMatching(/not awaiting finance review/i),
    );
    expect(row.twentyRecordId).toBe(failedStagedGift.twenty_record_id);
  });

  it.each([
    ["2027-01-01T07:30:00Z", /legal entity has no tax time zone/i],
    [null, /no payment record says when it was paid/i],
  ] as const)(
    "blocks approval of an undated gift with payment time %s and shows the current receipt status",
    (paidAt, reason) => {
      const row = buildCrmGiftHistoryRow({
        donation,
        donor,
        fund,
        missionary,
        stagedGift: {
          ...stagedGift,
          status: "needs_review",
          crm_post_status: "pending",
          receipt_status: "pending",
          gift_date: null,
          paid_at: paidAt,
        },
        isLineBasedGift: true,
        currentReceipt: { receiptStatus: "not_sent", delivery: null },
        viewerCapabilities: FULL_CAPABILITIES,
      });

      const approval = defined(
        defined(row.inlineActions).entries.find(
          (entry) => entry.actionType === "approve_staged_gift",
        ),
      );

      expect(row.receiptStatus).toBe("not_sent");
      expect(approval.available).toBe(false);
      expect(approval.blockedReason).toMatch(reason);
    },
  );

  it("gives resend the receipt status contribution detail gives it after a bounce", () => {
    const withheld = {
      state: "withheld" as const,
      factsVersion: null,
      receiptNumber: null,
      reason: null,
      attemptedAt: null,
      nextAttemptAt: null,
    };

    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift,
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      currentReceipt: { receiptStatus: "not_sent", delivery: withheld },
      viewerCapabilities: FULL_CAPABILITIES,
    });

    expect(row.receiptStatus).toBe("not_sent");
    expect(row.shared.receiptStatus).toBe("not_sent");
    expect(
      defined(row.inlineActions).entries.find(
        (entry) => entry.actionType === "resend_receipt",
      ),
    ).toMatchObject({
      available: false,
      blockedReason: "This receipt is withheld.",
    });
  });

  it("keeps PaymentIntent-only refund proof aligned for refund-capable requesters", () => {
    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift,
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: null },
      viewerCapabilities: [
        "contributions.run_refunds",
        "contributions.request_corrections",
      ],
    });

    expect(
      defined(row.inlineActions).entries.find(
        (entry) => entry.actionType === "refund",
      ),
    ).toMatchObject({
      actionType: "refund",
      available: false,
      blockedReason: LEGACY_REFUND_RETIRED_REASON,
    });
  });

  it.each([
    [7500, 7500, "partial_refund", "completed", LEGACY_REFUND_RETIRED_REASON],
    [7500, 8000, "partial_refund", "completed", LEGACY_REFUND_RETIRED_REASON],
    [
      15_000,
      10_000,
      "refunded",
      "refunded",
      "This gift is already fully refunded.",
    ],
    [7500, 0, "none", "completed", LEGACY_REFUND_RETIRED_REASON],
  ] as const)(
    "classifies CRM refunds on the original charge with corrected %i and refunded %i",
    (amount, refunded, refundState, paymentStatus, blockedReason) => {
      const row = buildCrmGiftHistoryRow({
        donation: { ...donation, amount, refund_amount: refunded },
        donor,
        fund,
        missionary,
        stagedGift,
        provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
        refundBasis: { originalAmountCents: 10_000 },
        viewerCapabilities: FULL_CAPABILITIES,
      });

      expect(row.refundState).toBe(refundState);
      expect(row.shared.refundState).toBe(refundState);
      expect(row.paymentStatus).toBe(paymentStatus);
      expect(row.amountCents).toBe(amount);
      expect(row.shared.amountCents).toBe(amount);
      expect(
        defined(row.inlineActions).entries.find(
          (entry) => entry.actionType === "refund",
        ),
      ).toMatchObject({ available: false, blockedReason });
    },
  );

  it("distinguishes retired legacy refund guidance from fully-refunded status on the original basis (#265)", () => {
    const row = buildCrmGiftHistoryRow({
      donation: {
        ...donation,
        amount: 1000,
        refund_amount: 2000,
      },
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: null },
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
      refundBasis: { originalAmountCents: 5000 },
      viewerCapabilities: [
        "contributions.view_detail",
        "contributions.run_refunds",
        "contributions.request_corrections",
      ],
    });

    const refundEntry = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "refund",
    );

    expect(refundEntry).toMatchObject({
      available: false,
      blockedReason: LEGACY_REFUND_RETIRED_REASON,
    });

    const detailAvailability = buildContributionActionAvailability({
      stagedGift: {
        id: stagedGift.id,
        status: stagedGift.status,
        receiptStatus: stagedGift.receipt_status,
      },
      paymentStatus: donation.status,
      refund: {
        amountCents: 5000,
        refundedAmountCents: 2000,
        hasProviderCharge: true,
      },
    });

    expect(refundEntry).toEqual(
      detailAvailability.find((entry) => entry.actionType === "refund"),
    );
  });

  it("blocks inline refunds on fully refunded gifts even when an adjustment raised the effective amount (#265)", () => {
    // $50.00 charge fully refunded; an amount correction raised the
    // effective amount to $100.00. The provider cannot refund more than it
    // charged, so the inline entry must stay blocked.
    const row = buildCrmGiftHistoryRow({
      donation: {
        ...donation,
        amount: 10_000,
        refund_amount: 5000,
        status: "refunded",
      },
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: null },
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
      refundBasis: { originalAmountCents: 5000 },
      // Approval-gated refunds require the requester to hold BOTH the refund
      // and correction-request capabilities (#270 authorization parity).
      viewerCapabilities: [
        "contributions.view_detail",
        "contributions.run_refunds",
        "contributions.request_corrections",
      ],
    });

    const refundEntry = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "refund",
    );

    expect(refundEntry).toMatchObject({
      available: false,
      blockedReason: "This gift is already fully refunded.",
    });
  });

  it("keeps refund availability identical inline and in detail for payment-intent-only gifts (#270)", () => {
    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: null },
      provider: { stripePaymentIntentId: "pi_only", stripeChargeId: null },
      viewerCapabilities: FULL_CAPABILITIES,
    });

    const detail = buildDetailForParity({
      stripePaymentIntentId: "pi_only",
      stripeChargeId: null,
    });

    const detailRefund = detail.actionAvailability.find(
      (entry) => entry.actionType === "refund",
    );

    const inlineRefund = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "refund",
    );

    expect(inlineRefund).toEqual(detailRefund);
    expect(inlineRefund).toMatchObject({
      available: false,
      blockedReason: LEGACY_REFUND_RETIRED_REASON,
    });
  });

  it("keeps no-staged-gift workflow actions visible with blocked reasons (#258)", () => {
    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: null,
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
      viewerCapabilities: [
        "contributions.view_detail",
        "contributions.request_corrections",
        "contributions.apply_corrections",
        "contributions.manage_receipts",
        "contributions.run_refunds",
        "contributions.use_provider_actions",
      ],
    });

    // Workflow actions stay visible with reasons instead of disappearing,
    // and never call the donation itself invalid.
    const approveEntry = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "approve_staged_gift",
    );

    expect(approveEntry).toMatchObject({ available: false });
    expect(approveEntry).toHaveProperty(
      "blockedReason",
      expect.stringMatching(/no finance review record/i),
    );
    expect(approveEntry).toHaveProperty(
      "nextStep",
      expect.stringMatching(/gift record is valid and read-only/i),
    );
    expect(approveEntry?.blockedReason).not.toMatch(
      /invalid|missing donation/i,
    );

    const receiptEntry = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "resend_receipt",
    );

    expect(receiptEntry).toMatchObject({ available: false });
    expect(receiptEntry).toHaveProperty(
      "blockedReason",
      expect.stringMatching(/no finance review record/i),
    );
    expect(receiptEntry).toHaveProperty(
      "nextStep",
      expect.stringMatching(/gift record is valid and read-only/i),
    );

    const refundEntry = defined(row.inlineActions).entries.find(
      (entry) => entry.actionType === "refund",
    );

    expect(refundEntry).toMatchObject({
      available: false,
      blockedReason: LEGACY_REFUND_RETIRED_REASON,
    });
  });

  it("hides inline operations the viewer has no capability for", () => {
    const row = buildCrmGiftHistoryRow({
      donation,
      donor,
      fund,
      missionary,
      stagedGift: { ...stagedGift, twenty_record_id: "twenty-hidden" },
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
      viewerCapabilities: [
        "contributions.view_detail",
        "contributions.request_corrections",
      ],
    });

    // Under the default approval policy, corrections, refunds, and provider
    // replay are request-capable actions and do not require direct-execution
    // capabilities.
    expect(
      defined(row.inlineActions)
        .entries.map((entry) => entry.actionType)
        .sort(),
    ).toEqual(["amount_correction", "fund_correction"]);
    expect(defined(row.inlineActions).nextBestActionType).toBeNull();
    expect(row.twentyRecordId).toBeNull();
  });
});
