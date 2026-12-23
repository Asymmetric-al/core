import { describe, expect, it } from "vitest";

import {
  LEGACY_CORRECTION_ACTION_TYPES,
  LEGACY_CORRECTION_RETIRED_REASON,
  LEGACY_REFUND_RETIRED_REASON,
} from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

type ContributionDetailInputForTest = Parameters<
  typeof buildContributionDetail
>[0];

type ContributionAdjustmentForTest = NonNullable<
  ContributionDetailInputForTest["adjustments"]
>[number];

type ContributionDetailForTest = ReturnType<typeof buildContributionDetail>;

function donationInput(
  overrides: Partial<ContributionDetailInputForTest["donation"]> = {},
): ContributionDetailInputForTest["donation"] {
  return {
    id: "donation_test",
    tenantId: "tenant_1",
    donorId: "donor_1",
    missionaryId: null,
    fundId: "fund_1",
    amount: 10_000,
    currency: "usd",
    status: "completed",
    donationType: "one_time",
    paymentMethod: "card",
    isRecurring: false,
    recurringInterval: null,
    notes: null,
    stripePaymentIntentId: "pi_test",
    stripeChargeId: "ch_test",
    giftDate: "2026-05-20",
    campaignId: null,
    pledgeId: null,
    processedAt: null,
    completedAt: "2026-05-20T00:00:00.000Z",
    failedAt: null,
    errorCode: null,
    errorMessage: null,
    refundedAt: null,
    refundAmount: 0,
    source: "online",
    createdAt: "2026-05-20T00:00:00.000Z",
    updatedAt: "2026-05-21T00:00:00.000Z",
    ...overrides,
  };
}

function adjustmentInput(
  overrides: Partial<ContributionAdjustmentForTest> = {},
): ContributionAdjustmentForTest {
  return {
    id: "adj_test",
    adjustmentType: "amount_correction",
    status: "applied",
    effectiveValues: { amountCents: 9000 },
    reason: "test correction",
    actorProfileId: "profile_1",
    sourceSurface: "contribution_hub",
    createdAt: "2026-05-21T00:00:00.000Z",
    ...overrides,
  };
}

function availabilityFor(
  detail: ContributionDetailForTest,
  actionType: string,
) {
  const entry = detail.actionAvailability.find(
    (candidate) => candidate.actionType === actionType,
  );

  if (!entry) {
    throw new Error(`No availability entry for ${actionType}`);
  }

  return entry;
}

describe("contribution operations detail read model", () => {
  it.each([true, false])(
    "answers the refund the same with and without the processor ids: the gift says itself whether it was charged (%s)",
    (hasProviderCharge) => {
      const charge = hasProviderCharge
        ? { stripePaymentIntentId: "pi_seen", stripeChargeId: "ch_seen" }
        : { stripePaymentIntentId: null, stripeChargeId: null };

      const withIds = buildContributionDetail({
        donation: donationInput({ ...charge, hasProviderCharge }),
      });

      const withoutIds = buildContributionDetail({
        donation: donationInput({
          stripePaymentIntentId: null,
          stripeChargeId: null,
          hasProviderCharge,
        }),
      });

      expect(availabilityFor(withoutIds, "refund")).toEqual(
        availabilityFor(withIds, "refund"),
      );
      expect(availabilityFor(withoutIds, "refund").blockedReason).toBe(
        hasProviderCharge
          ? LEGACY_REFUND_RETIRED_REASON
          : "This gift has no payment provider charge to refund against.",
      );
    },
  );

  it("shows the posted amount and fund in staff detail while preserving the original charge", () => {
    const donation = donationInput({ intakeFormat: "line_based" });

    const updatedFund = {
      id: "fund_2",
      name: "Field support",
      missionary_id: null,
      goal_amount: null,
      start_date: null,
      end_date: null,
    };

    const postedLines = [
      {
        donation_id: donation.id,
        line_number: 1,
        fund_id: updatedFund.id,
        fund_name: "Field support — current designation",
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: false,
        amount: 12_000,
      },
    ];

    const detail = buildContributionDetail({
      donation,
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      postedLines,
      allocationFunds: [updatedFund],
      allocations: [
        {
          id: "staged",
          amount: 10_000,
          fund_id: "fund_1",
          missionary_id: null,
          memo: null,
        },
      ],
    });

    expect(detail.shared.amountCents).toBe(12_000);
    expect(detail.shared.designationSummary).toMatchObject({
      fundId: "fund_2",
      fundName: "Field support — current designation",
    });
    expect(detail.designations.lines).toMatchObject([
      { amountCents: 12_000, fundId: "fund_2" },
    ]);
    expect(detail.effective.amountCents).toBe(12_000);
    expect(detail.original.amountCents).toBe(10_000);
  });

  it("does not mark an unchanged posted allocation as a correction", () => {
    const donation = donationInput({
      intakeFormat: "line_based",
      fundId: null,
    });

    const detail = buildContributionDetail({
      donation,
      isPostedLineBasedGift: true,
      postedLines: [
        {
          donation_id: donation.id,
          line_number: 1,
          fund_id: "fund_2",
          fund_name: "Field support",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: false,
          amount: 10_000,
        },
      ],
      allocations: [
        {
          id: "staged",
          amount: 10_000,
          fund_id: "fund_2",
          missionary_id: null,
          memo: "Original note",
        },
      ],
    });

    expect(detail.effective.changedFields).toEqual([]);
    expect(detail.effective.materiallyDiffers).toBe(false);
    expect(detail.designations.lines[0]?.memo).toBe("Original note");
    expect(detail.shared.amountNetOfRefunds).toBe(true);
    expect(detail.shared.correctionState).toBe("none");

    const pendingDetail = buildContributionDetail({
      donation,
      isPostedLineBasedGift: true,
      postedCorrectionState: "pending",
      postedLines: [
        {
          donation_id: donation.id,
          line_number: 1,
          fund_id: "fund_2",
          fund_name: "Field support",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: false,
          amount: 10_000,
        },
      ],
    });

    expect(pendingDetail.shared.correctionState).toBe("pending");
    expect(pendingDetail.shared.amountNetOfRefunds).toBe(true);

    const appliedDetail = buildContributionDetail({
      donation,
      isPostedLineBasedGift: true,
      postedCorrectionState: "applied",
      postedLines: [
        {
          donation_id: donation.id,
          line_number: 1,
          fund_id: "fund_2",
          fund_name: "Field support",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: false,
          amount: 8000,
        },
      ],
    });

    expect(appliedDetail.shared.correctionState).toBe("applied");
    expect(appliedDetail.shared.amountNetOfRefunds).toBe(true);
  });

  it("builds canonical staff and donor-visible contribution truth", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_1",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: "missionary_1",
        fundId: "fund_1",
        amount: 12_000,
        currency: "usd",
        status: "refunded",
        donationType: "recurring",
        paymentMethod: "card",
        isRecurring: true,
        recurringInterval: "month",
        notes: "internal note",
        stripePaymentIntentId: "pi_123",
        stripeChargeId: "ch_123",
        giftDate: "2026-05-01T00:00:00.000Z",
        campaignId: "campaign_1",
        pledgeId: "pledge_1",
        processedAt: "2026-05-01T00:01:00.000Z",
        completedAt: "2026-05-01T00:02:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: "2026-05-02T00:00:00.000Z",
        refundAmount: 12_000,
        source: "online",
        createdAt: "2026-05-01T00:00:00.000Z",
        updatedAt: "2026-05-02T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: "profile_1",
        name: "Jordan Donor",
        email: "jordan@example.com",
        phone: "555-0100",
        mobile: "555-0101",
        location: "Austin, TX",
        organization: "Jordan Family",
      },
      fund: { id: "fund_1", name: "General Fund" },
      missionary: { id: "missionary_1", name: "Riley Worker" },
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: "twenty_1",
      },
      auditEvents: [
        {
          id: "audit_1",
          actionType: "refund",
          sourceSurface: "contribution_hub",
          reason: "duplicate gift",
          createdAt: "2026-05-02T00:00:00.000Z",
        },
      ],
      corrections: [
        {
          id: "correction_1",
          correctionType: "refund_correction",
          status: "applied",
        },
      ],
    });

    expect(detail.id).toBe("donation_1");
    expect(detail.donor?.phoneNumbers).toEqual(["555-0100", "555-0101"]);
    expect(detail.payment.stripe.paymentIntentId).toBe("pi_123");
    expect(detail.payment.stripe.chargeId).toBe("ch_123");
    expect(detail.refund.status).toBe("refunded");
    expect(detail.refund.amount).toBe(12_000);
    expect(detail.receipt.status).toBe("sent");
    expect(detail.recurring.isRecurring).toBe(true);
    expect(detail.crm.postStatus).toBe("posted");
    expect(detail.auditEvents).toHaveLength(1);
    expect(detail.corrections).toHaveLength(1);
    expect(detail.donorVisible.status).toBe("Refunded");
    expect(detail.donorVisible.historyUpdatedImmediately).toBe(true);
  });

  it("passes persisted stripe refund ids through payment.stripe.refundIds", () => {
    const detail = buildContributionDetail({
      donation: donationInput({ stripeRefundIds: ["re_1", "re_2"] }),
    });

    expect(detail.payment.stripe.refundIds).toEqual(["re_1", "re_2"]);
  });

  it("defaults refund ids to an empty list when the donation input omits them", () => {
    const detail = buildContributionDetail({ donation: donationInput() });

    expect(detail.payment.stripe.refundIds).toEqual([]);
  });

  it("keeps partial refunds distinct from full refunds in donor-visible staff detail", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_1",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: null,
        amount: 12_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_123",
        stripeChargeId: "ch_123",
        giftDate: "2026-05-01T00:00:00.000Z",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-01T00:02:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: "2026-05-02T00:00:00.000Z",
        refundAmount: 2500,
        source: "online",
        createdAt: "2026-05-01T00:00:00.000Z",
        updatedAt: "2026-05-02T00:00:00.000Z",
      },
    });

    expect(detail.refund.status).toBe("partial_refund");
    expect(detail.donorVisible.status).toBe("Partially Refunded");
  });

  it("embeds the shared contribution row contract so detail and rows cannot drift", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_2",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: "missionary_1",
        fundId: "fund_1",
        amount: 25_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_900",
        stripeChargeId: null,
        giftDate: "2026-05-10",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: null,
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-10T08:00:00.000Z",
        updatedAt: "2026-05-10T08:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Alice Johnson",
        email: "alice@example.com",
        phone: null,
        location: null,
        organization: null,
      },
      fund: { id: "fund_1", name: "Clean Water Initiative" },
      missionary: { id: "missionary_1", name: "John Martinez" },
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: null,
      },
      corrections: [
        { id: "c1", correctionType: "amount_correction", status: "pending" },
      ],
    });

    expect(detail.actionAvailability).toEqual([
      {
        actionType: "approve_staged_gift",
        available: false,
        blockedReason:
          "This gift is not awaiting finance review (current workflow state: posted).",
        nextStep:
          "Approval is only needed while a gift is received or needs review.",
        riskLevel: "low",
      },
      {
        actionType: "resend_receipt",
        available: false,
        blockedReason: "Receipts cannot be sent for gifts in the older format.",
        nextStep:
          "Check the gift's receipt history before contacting the donor.",
        riskLevel: "low",
      },
      {
        actionType: "refund",
        available: false,
        blockedReason: LEGACY_REFUND_RETIRED_REASON,
        nextStep:
          "Approve and post eligible gifts, then open the Posted gift requests panel on the contribution detail screen to request a refund.",
        riskLevel: "high",
      },
      ...LEGACY_CORRECTION_ACTION_TYPES.map((actionType) => ({
        actionType,
        available: false,
        blockedReason: LEGACY_CORRECTION_RETIRED_REASON,
        nextStep:
          "Open the Posted gift requests panel on the contribution detail screen for posted gifts, or use allocation review before approving and posting.",
        riskLevel: [
          "allocation_correction",
          "receipt_correction",
          "statement_correction",
        ].includes(actionType)
          ? "medium"
          : "high",
      })),
    ]);

    const approveEntry = availabilityFor(detail, "approve_staged_gift");
    expect(approveEntry.blockedReason).toMatch(/not awaiting finance review/i);
    expect(approveEntry.nextStep).toMatch(/received or needs review/i);

    expect(detail.shared).toEqual({
      donationId: "donation_2",
      amountCents: 25_000,
      currencyCode: "USD",
      giftDate: "2026-05-10",
      donorId: "donor_1",
      donorName: "Alice Johnson",
      designationSummary: {
        fundId: "fund_1",
        fundName: "Clean Water Initiative",
        missionaryId: "missionary_1",
        missionaryName: "John Martinez",
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "sent",
      crmPostStatus: "posted",
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "pending",
      recurringLinkState: "none",
    });
  });

  it("returns read-only truth with blocked workflow actions for gifts without staged gifts", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_3",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: null,
        amount: 7500,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "check",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: null,
        stripeChargeId: null,
        giftDate: "2026-03-15",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-03-15T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "mail",
        createdAt: "2026-03-15T00:00:00.000Z",
        updatedAt: "2026-03-15T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Legacy Donor",
        email: null,
        phone: null,
        location: null,
        organization: null,
      },
    });

    expect(detail.stagedGift).toBeNull();
    expect(detail.shared.amountCents).toBe(7500);
    expect(detail.shared.designationSummary.fundName).toBe("No fund");
    // Receipt state stays a normal workflow state, not an error: without a
    // staged gift the receipt has simply not been produced yet (#258).
    expect(detail.receipt.status).toBe("pending");
    expect(detail.shared.receiptStatus).toBe("pending");
    // Donor context renders for read-only gifts.
    expect(detail.donor).toMatchObject({ id: "donor_1", name: "Legacy Donor" });

    for (const action of ["approve_staged_gift", "resend_receipt"] as const) {
      expect(availabilityFor(detail, action)).toMatchObject({
        available: false,
        blockedReason:
          "This gift has no finance review record, so you can't approve it or send a receipt here.",
        nextStep:
          "The gift record is valid and read-only. Check its payment status. Don't enter the gift again.",
      });
    }

    // Refund execution is wired (AL-265), but a gift without any provider
    // charge still has nothing to refund against.
    const refundEntry = detail.actionAvailability.find(
      (entry) => entry.actionType === "refund",
    );

    expect(refundEntry?.available).toBe(false);
    expect(refundEntry?.blockedReason).toMatch(
      /no payment provider charge to refund against/i,
    );
  });

  it("exposes a first-class designation set for split gifts that reconciles to the gift amount", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_4",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: "fund_1",
        amount: 30_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_1",
        stripeChargeId: null,
        giftDate: "2026-05-20",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-20T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-20T00:00:00.000Z",
        updatedAt: "2026-05-20T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Split Donor",
        email: "split@example.com",
        phone: null,
        location: null,
        organization: null,
      },
      fund: { id: "fund_1", name: "Clean Water Initiative" },
      allocations: [
        {
          id: "alloc_1",
          amount: 10_000,
          fund_id: "fund_1",
          missionary_id: null,
          memo: "water",
        },
        {
          id: "alloc_2",
          amount: 20_000,
          fund_id: "fund_2",
          missionary_id: "missionary_1",
          memo: null,
        },
      ],
      allocationFunds: [
        {
          id: "fund_1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 50_000,
          start_date: null,
          end_date: null,
        },
        {
          id: "fund_2",
          name: "Martinez Family Support",
          missionary_id: "missionary_1",
          goal_amount: 0,
          start_date: null,
          end_date: null,
        },
      ],
      allocationMissionaries: [
        { id: "missionary_1", display_name: "John Martinez" },
      ],
    });

    expect(detail.designations.lines).toHaveLength(2);
    expect(detail.designations.totalAmountCents).toBe(30_000);
    expect(detail.designations.reconcilesToGiftAmount).toBe(true);
    expect(detail.designations.lines[0]).toMatchObject({
      fundName: "Clean Water Initiative",
      fundType: "project",
      memo: "water",
    });
    expect(detail.designations.lines[1]).toMatchObject({
      fundName: "Martinez Family Support",
      fundType: "missionary",
      missionaryName: "John Martinez",
    });

    // The shared row summary derives from the same designation set.
    expect(detail.shared.designationSummary).toEqual({
      fundId: null,
      fundName: "2 designations",
      missionaryId: null,
      missionaryName: null,
      lineCount: 2,
    });

    // No designation is labeled primary anywhere in the payload.
    expect(detail).not.toHaveProperty("designation");
  });

  it("rebuilds the designation set from applied allocation adjustments against the effective amount (#259)", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_5",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: "fund_1",
        amount: 30_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_1",
        stripeChargeId: null,
        giftDate: "2026-05-20",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-20T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-20T00:00:00.000Z",
        updatedAt: "2026-05-20T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Corrected Donor",
        email: null,
        phone: null,
        location: null,
        organization: null,
      },
      fund: { id: "fund_1", name: "Clean Water Initiative" },
      allocations: [
        {
          id: "alloc_1",
          amount: 30_000,
          fund_id: "fund_1",
          missionary_id: null,
          memo: null,
        },
      ],
      allocationFunds: [
        {
          id: "fund_1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 50_000,
          start_date: null,
          end_date: null,
        },
        {
          id: "fund_2",
          name: "Martinez Family Support",
          missionary_id: "missionary_1",
          goal_amount: 0,
          start_date: null,
          end_date: null,
        },
      ],
      allocationMissionaries: [
        { id: "missionary_1", display_name: "John Martinez" },
      ],
      adjustments: [
        {
          id: "adjustment_1",
          adjustmentType: "allocation_correction",
          status: "applied",
          effectiveValues: {
            amountCents: 35_000,
            designationLines: [
              {
                id: "line_1",
                amountCents: 15_000,
                fundId: "fund_1",
                missionaryId: null,
                memo: "reassigned",
              },
              {
                id: "line_2",
                amountCents: 20_000,
                fundId: "fund_2",
                missionaryId: "missionary_1",
                memo: null,
              },
            ],
          },
          reason: "Donor split the corrected gift across two funds.",
          actorProfileId: "profile_1",
          sourceSurface: "contribution_hub",
          createdAt: "2026-05-21T00:00:00.000Z",
        },
      ],
    });

    // Adjustment records replace, never rewrite: the designation set derives
    // from the applied replacement lines and reconciles to the EFFECTIVE
    // amount, not the original 30_000 (ADR-CD-004 + ADR-CD-008).
    expect(detail.effective.amountCents).toBe(35_000);
    expect(detail.designations.lines).toHaveLength(2);
    expect(detail.designations.lines.map((line) => line.id)).toEqual([
      "line_1",
      "line_2",
    ]);
    expect(detail.designations.lines[0]).toMatchObject({
      amountCents: 15_000,
      fundName: "Clean Water Initiative",
      memo: "reassigned",
    });
    expect(detail.designations.lines[1]).toMatchObject({
      amountCents: 20_000,
      fundName: "Martinez Family Support",
      fundType: "missionary",
      missionaryName: "John Martinez",
    });
    expect(detail.designations.totalAmountCents).toBe(35_000);
    expect(detail.designations.reconcilesToGiftAmount).toBe(true);
    expect(detail.designations.issues).toEqual([]);

    // The shared summary derives from the same rebuilt set on every surface.
    expect(detail.shared.designationSummary.lineCount).toBe(2);
    expect(detail.shared.designationSummary.fundName).toBe("2 designations");
  });

  it("says a line with neither fund nor worker has no fund and surfaces the issue in detail (#259)", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_6",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: null,
        amount: 12_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_2",
        stripeChargeId: null,
        giftDate: "2026-05-22",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-22T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-22T00:00:00.000Z",
        updatedAt: "2026-05-22T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Fundless Donor",
        email: null,
        phone: null,
        location: null,
        organization: null,
      },
      allocations: [
        {
          id: "alloc_fundless",
          amount: 12_000,
          fund_id: null,
          missionary_id: null,
          memo: null,
        },
      ],
    });

    expect(detail.designations.lines).toHaveLength(1);
    expect(detail.designations.lines[0]).toMatchObject({
      fundId: null,
      fundName: "No fund",
      fundType: "general",
    });
    expect(detail.designations.reconcilesToGiftAmount).toBe(true);
    expect(
      detail.designations.issues.some((issue) => /no fund/i.test(issue)),
    ).toBe(true);
  });

  it("links the internal recurring agreement first and warns on provider-only recurrence", () => {
    const base = {
      id: "donation_r",
      tenantId: "tenant_1",
      donorId: "donor_1",
      missionaryId: null,
      fundId: null,
      amount: 5000,
      currency: "usd",
      status: "completed",
      donationType: "recurring",
      paymentMethod: "card",
      notes: null,
      stripePaymentIntentId: "pi_r",
      stripeChargeId: null,
      giftDate: "2026-06-01",
      campaignId: null,
      processedAt: null,
      completedAt: null,
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    };

    const linked = buildContributionDetail({
      donation: {
        ...base,
        isRecurring: true,
        recurringInterval: "month",
        pledgeId: "pledge_1",
      },
      recurringAgreement: {
        id: "pledge_1",
        status: "active",
        frequency: "monthly",
        amountCents: 5000,
        currencyCode: "USD",
        fundId: "fund_1",
        fundName: "General Fund",
        missionaryId: "missionary_1",
        missionaryName: "Riley Worker",
        nextExpectedGiftAt: "2026-07-01T00:00:00.000Z",
        stripeSubscriptionId: "sub_1",
        linkedGiftCount: 6,
        lastLinkedGiftAt: "2026-06-01T00:00:00.000Z",
      },
    });

    expect(linked.recurring.agreement?.id).toBe("pledge_1");
    expect(linked.recurring.agreement).toMatchObject({
      missionaryId: "missionary_1",
      missionaryName: "Riley Worker",
      linkedGiftCount: 6,
      lastLinkedGiftAt: "2026-06-01T00:00:00.000Z",
    });
    expect(linked.recurring.providerRecurrenceWithoutAgreement).toBe(false);
    expect(linked.shared.recurringLinkState).toBe("agreement_linked");

    const linkedWithoutLoadedAgreement = buildContributionDetail({
      donation: {
        ...base,
        isRecurring: true,
        recurringInterval: "month",
        pledgeId: "pledge_1",
      },
    });

    expect(linkedWithoutLoadedAgreement.recurring.agreement).toBeNull();
    expect(linkedWithoutLoadedAgreement.recurring.isRecurring).toBe(true);
    expect(
      linkedWithoutLoadedAgreement.recurring.providerRecurrenceWithoutAgreement,
    ).toBe(false);
    expect(linkedWithoutLoadedAgreement.shared.recurringLinkState).toBe(
      "agreement_linked",
    );

    const providerOnly = buildContributionDetail({
      donation: {
        ...base,
        isRecurring: true,
        recurringInterval: "month",
        pledgeId: null,
      },
    });

    expect(providerOnly.recurring.agreement).toBeNull();
    expect(providerOnly.recurring.providerRecurrenceWithoutAgreement).toBe(
      true,
    );
    expect(providerOnly.shared.recurringLinkState).toBe("provider_only");

    const oneTime = buildContributionDetail({
      donation: {
        ...base,
        isRecurring: false,
        recurringInterval: null,
        pledgeId: null,
      },
    });

    expect(oneTime.recurring.providerRecurrenceWithoutAgreement).toBe(false);
    expect(oneTime.shared.recurringLinkState).toBe("none");

    // A one-time gift under a recurring agreement keeps its one-time label;
    // the pledge link only drives agreement-context visibility (ADR-CD-007).
    const oneTimeWithAgreementLink = buildContributionDetail({
      donation: {
        ...base,
        isRecurring: false,
        recurringInterval: null,
        pledgeId: "pledge_1",
      },
    });

    expect(oneTimeWithAgreementLink.recurring.isRecurring).toBe(false);
    expect(oneTimeWithAgreementLink.recurring.pledgeId).toBe("pledge_1");
    expect(
      oneTimeWithAgreementLink.recurring.providerRecurrenceWithoutAgreement,
    ).toBe(false);
    expect(oneTimeWithAgreementLink.shared.recurringLinkState).toBe(
      "agreement_linked",
    );
  });

  it("reads a line-based monthly gift as linked to its commitment when the pledge column is empty", () => {
    const detail = buildContributionDetail({
      donation: donationInput({
        intakeFormat: "line_based",
        isRecurring: true,
        recurringInterval: null,
        pledgeId: null,
      }),
    });

    expect(detail.shared.recurringLinkState).toBe("agreement_linked");
    expect(detail.recurring).toEqual({
      isRecurring: true,
      interval: null,
      pledgeId: null,
      agreement: null,
      providerRecurrenceWithoutAgreement: false,
    });
  });

  it.each([
    ["a legacy header gift", { intakeFormat: "legacy_header" }],
    ["a gift with a null intake format", { intakeFormat: null }],
    ["a gift with no intake format", {}],
  ])(
    "keeps the reconciliation gap on %s that recurs without a pledge",
    (_label, intake) => {
      const detail = buildContributionDetail({
        donation: donationInput({
          ...intake,
          isRecurring: true,
          recurringInterval: null,
          pledgeId: null,
        }),
      });

      expect(detail.shared.recurringLinkState).toBe("provider_only");
      expect(detail.recurring.providerRecurrenceWithoutAgreement).toBe(true);
    },
  );

  it("reads a line-based one-time gift as not recurring", () => {
    const detail = buildContributionDetail({
      donation: donationInput({
        intakeFormat: "line_based",
        isRecurring: false,
        recurringInterval: null,
        pledgeId: null,
      }),
    });

    expect(detail.shared.recurringLinkState).toBe("none");
    expect(detail.recurring.isRecurring).toBe(false);
    expect(detail.recurring.providerRecurrenceWithoutAgreement).toBe(false);
  });

  it("keeps the revision stable when agreement gift-history context changes", () => {
    const donation = donationInput({
      pledgeId: "pledge_1",
      updatedAt: "2026-05-21T00:00:00.000Z",
    });

    const agreement = {
      id: "pledge_1",
      status: "active",
      frequency: "monthly",
      amountCents: 5000,
      currencyCode: "USD",
      fundId: null,
      fundName: null,
      missionaryId: null,
      missionaryName: null,
      nextExpectedGiftAt: null,
      stripeSubscriptionId: null,
      linkedGiftCount: 3,
      lastLinkedGiftAt: "2026-05-01T00:00:00.000Z",
    };

    const before = buildContributionDetail({
      donation,
      recurringAgreement: agreement,
    });

    // A new gift arriving under the same agreement changes only the
    // gift-history context; it must not invalidate in-flight corrections
    // on this gift via the optimistic-concurrency revision.
    const after = buildContributionDetail({
      donation,
      recurringAgreement: {
        ...agreement,
        linkedGiftCount: 4,
        lastLinkedGiftAt: "2026-06-01T00:00:00.000Z",
      },
    });

    expect(after.recurring.agreement?.linkedGiftCount).toBe(4);
    expect(after.revision).toBe(before.revision);
  });

  it("derives effective values from applied adjustments while preserving the original", () => {
    const detail = buildContributionDetail({
      donation: {
        id: "donation_5",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: "fund_1",
        amount: 25_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_1",
        stripeChargeId: null,
        giftDate: "2026-05-20",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-20T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-20T00:00:00.000Z",
        updatedAt: "2026-05-21T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Adjusted Donor",
        email: "adjusted@example.com",
        phone: null,
        location: null,
        organization: null,
      },
      fund: { id: "fund_1", name: "Clean Water Initiative" },
      allocationFunds: [
        {
          id: "fund_1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 0,
          start_date: null,
          end_date: null,
        },
        {
          id: "fund_2",
          name: "Disaster Relief",
          missionary_id: null,
          goal_amount: 0,
          start_date: null,
          end_date: null,
        },
      ],
      adjustments: [
        {
          id: "adj_1",
          adjustmentType: "amount_correction",
          status: "applied",
          effectiveValues: { amountCents: 20_000 },
          reason: "data entry error",
          actorProfileId: "profile_1",
          sourceSurface: "contribution_hub",
          createdAt: "2026-05-21T00:00:00.000Z",
        },
        {
          id: "adj_2",
          adjustmentType: "fund_correction",
          status: "applied",
          effectiveValues: { fundId: "fund_2" },
          reason: "donor intent clarified",
          actorProfileId: "profile_1",
          sourceSurface: "donor_crm_record",
          createdAt: "2026-05-22T00:00:00.000Z",
        },
      ],
    });

    // Original donation truth is preserved and visible.
    expect(detail.original).toEqual({
      amountCents: 25_000,
      fundId: "fund_1",
      missionaryId: null,
      paymentStatus: "completed",
    });

    // Effective values derive from original + applied adjustments.
    expect(detail.effective.amountCents).toBe(20_000);
    expect(detail.effective.fundId).toBe("fund_2");
    expect(detail.effective.materiallyDiffers).toBe(true);
    expect(detail.amount.value).toBe(20_000);
    expect(detail.shared.amountCents).toBe(20_000);
    expect(detail.shared.designationSummary.fundName).toBe("Disaster Relief");
    expect(detail.designations.totalAmountCents).toBe(20_000);

    // Adjustment history and version metadata are part of the contract.
    expect(detail.adjustments).toHaveLength(2);
    expect(detail.revision).toMatch(
      /^2026-05-21T00:00:00\.000Z#2#[a-f0-9]{16}$/,
    );
  });

  it("preserves corrected fund ids when fund metadata is not loaded", () => {
    const detail = buildContributionDetail({
      donation: donationInput({ fundId: "fund_1" }),
      allocationFunds: [
        {
          id: "fund_1",
          name: "Original Fund",
          missionary_id: null,
          goal_amount: 0,
          start_date: null,
          end_date: null,
        },
      ],
      adjustments: [
        adjustmentInput({
          adjustmentType: "fund_correction",
          effectiveValues: { fundId: "fund_2" },
        }),
      ],
    });

    expect(detail.effective.fundId).toBe("fund_2");
    expect(detail.designations.lines[0]).toMatchObject({
      fundId: "fund_2",
      fundName: "Unnamed fund",
    });
    expect(detail.shared.designationSummary).toMatchObject({
      fundId: "fund_2",
      fundName: "Unnamed fund",
    });
    expect(detail.designations.issues).toEqual([
      expect.stringMatching(/references a fund that could not be found/),
    ]);
  });

  it.each([
    {
      scenario: "a refund equal to a downward correction leaves charge balance",
      correctedAmountCents: 7500,
      refundedAmountCents: 7500,
      refundStatus: "partial_refund",
      sharedPaymentStatus: "completed",
      donorVisibleStatus: "Partially Refunded",
      refundBlockedReason: LEGACY_REFUND_RETIRED_REASON,
    },
    {
      scenario:
        "a refund exceeding a downward correction leaves charge balance",
      correctedAmountCents: 7500,
      refundedAmountCents: 8000,
      refundStatus: "partial_refund",
      sharedPaymentStatus: "completed",
      donorVisibleStatus: "Partially Refunded",
      refundBlockedReason: LEGACY_REFUND_RETIRED_REASON,
    },
    {
      scenario:
        "an upward correction does not create balance on a refunded charge",
      correctedAmountCents: 15_000,
      refundedAmountCents: 10_000,
      refundStatus: "refunded",
      sharedPaymentStatus: "refunded",
      donorVisibleStatus: "Refunded",
      refundBlockedReason: "This gift is already fully refunded.",
    },
    {
      scenario: "a corrected gift without refunds uses retired refund guidance",
      correctedAmountCents: 7500,
      refundedAmountCents: 0,
      refundStatus: "none",
      sharedPaymentStatus: "completed",
      donorVisibleStatus: "Succeeded",
      refundBlockedReason: LEGACY_REFUND_RETIRED_REASON,
    },
  ])("uses the original charge for refund truth: $scenario", (testCase) => {
    const detail = buildContributionDetail({
      donation: donationInput({
        amount: 10_000,
        refundAmount: testCase.refundedAmountCents,
        refundedAt:
          testCase.refundedAmountCents > 0 ? "2026-05-22T00:00:00.000Z" : null,
      }),
      adjustments: [
        adjustmentInput({
          id: "adj_amount",
          effectiveValues: { amountCents: testCase.correctedAmountCents },
        }),
      ],
    });

    expect(detail.original.amountCents).toBe(10_000);
    expect(detail.effective.amountCents).toBe(testCase.correctedAmountCents);
    expect(detail.amount.value).toBe(testCase.correctedAmountCents);
    expect(detail.shared.amountCents).toBe(testCase.correctedAmountCents);
    expect(detail.donorVisible.amount).toBe(testCase.correctedAmountCents);
    expect(detail.designations.totalAmountCents).toBe(
      testCase.correctedAmountCents,
    );
    expect(detail.designations.reconcilesToGiftAmount).toBe(true);
    expect(detail.refund.amount).toBe(testCase.refundedAmountCents);
    expect(detail.shared.refundedAmountCents).toBe(
      testCase.refundedAmountCents,
    );
    expect(availabilityFor(detail, "refund")).toMatchObject({
      available: false,
      blockedReason: testCase.refundBlockedReason,
    });
    expect(detail.refund.status).toBe(testCase.refundStatus);
    expect(detail.shared.refundState).toBe(testCase.refundStatus);
    expect(detail.shared.paymentStatus).toBe(testCase.sharedPaymentStatus);
    expect(detail.donorVisible.status).toBe(testCase.donorVisibleStatus);
  });

  it("gates actions and donor-visible status from effective payment status", () => {
    const detail = buildContributionDetail({
      donation: donationInput({
        status: "completed",
        stripeChargeId: "ch_test",
      }),
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: null,
      },
      adjustments: [
        adjustmentInput({
          id: "adj_payment_status",
          adjustmentType: "payment_status_correction",
          effectiveValues: { paymentStatus: "failed" },
        }),
      ],
    });

    expect(detail.payment.status).toBe("failed");
    expect(detail.shared.paymentStatus).toBe("failed");
    expect(detail.donorVisible.status).toBe("Failed");
    const receiptEntry = availabilityFor(detail, "resend_receipt");
    expect(receiptEntry.available).toBe(false);
    expect(receiptEntry.blockedReason).toMatch(/not completed/i);

    const refundEntry = availabilityFor(detail, "refund");
    expect(refundEntry.available).toBe(false);
    expect(refundEntry.blockedReason).toMatch(/only completed payments/i);
    expect(receiptEntry).toMatchObject({
      available: false,
      blockedReason: "The payment is not completed yet.",
    });
    expect(refundEntry).toMatchObject({
      available: false,
      blockedReason: "Only completed payments can be refunded.",
    });
  });

  it("marks legacy PaymentIntent-only gifts unavailable with retired refund guidance instead of missing-charge", () => {
    const detail = buildContributionDetail({
      donation: donationInput({
        stripePaymentIntentId: "pi_only",
        stripeChargeId: null,
      }),
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: null,
      },
    });

    expect(detail.payment.stripe.paymentIntentId).toBe("pi_only");
    expect(detail.payment.stripe.chargeId).toBeNull();
    expect(availabilityFor(detail, "refund")).toMatchObject({
      available: false,
      blockedReason: LEGACY_REFUND_RETIRED_REASON,
    });
  });

  it("keeps designation failure evidence", () => {
    const detail = buildContributionDetail({
      donation: donationInput(),
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: "twenty_parent",
      },
      crmLinks: [
        {
          id: "link_child",
          scope: "designation",
          allocationId: "alloc_1",
          linkStatus: "failed",
          twentyRecordId: null,
          lastError: "Twenty rejected the designation record.",
        },
      ],
    });

    expect(detail.crm.failedScopes).toEqual([
      { scope: "designation", allocationId: "alloc_1" },
    ]);
    expect(detail.crm.designationRecords).toEqual([
      expect.objectContaining({
        allocationId: "alloc_1",
        status: "failed",
        lastError: "Twenty rejected the designation record.",
      }),
    ]);
  });

  it("keeps revision bytes for reordered correction fields and excludes unowned keys", () => {
    for (const effectiveValues of [
      { ignored: 12, missionaryId: null, amountCents: 0, fundId: null },
      { fundId: null, amountCents: 0, missionaryId: null, ignored: 23 },
    ]) {
      const detail = buildContributionDetail({
        donation: donationInput(),
        adjustments: [adjustmentInput({ effectiveValues })],
      });

      expect(detail.revision).toBe(
        "2026-05-21T00:00:00.000Z#1#7dfb9d5732ebf497",
      );
    }
  });

  it("changes revision when adjustment state changes with the same donation timestamp and count", () => {
    const donation = donationInput({
      updatedAt: "2026-05-21T00:00:00.000Z",
    });

    const adjustment = adjustmentInput({
      id: "adj_same_count",
      effectiveValues: { amountCents: 8000 },
    });

    const applied = buildContributionDetail({
      donation,
      adjustments: [adjustment],
    });

    const reversed = buildContributionDetail({
      donation,
      adjustments: [{ ...adjustment, status: "reversed" }],
    });

    expect(applied.revision).toMatch(
      /^2026-05-21T00:00:00\.000Z#1#[a-f0-9]{16}$/,
    );
    expect(reversed.revision).toMatch(
      /^2026-05-21T00:00:00\.000Z#1#[a-f0-9]{16}$/,
    );
    expect(reversed.revision).not.toBe(applied.revision);
  });

  it("changes revision when staged gift workflow state changes", () => {
    const donation = donationInput({
      updatedAt: "2026-05-21T00:00:00.000Z",
    });

    const pending = buildContributionDetail({
      donation,
      stagedGift: {
        id: "staged_1",
        status: "pending_review",
        receiptStatus: "pending",
        crmPostStatus: "queued",
        reviewReason: null,
        twentyRecordId: null,
      },
    });

    const posted = buildContributionDetail({
      donation,
      stagedGift: {
        id: "staged_1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
        reviewReason: null,
        twentyRecordId: "twenty_1",
      },
    });

    expect(posted.revision).not.toBe(pending.revision);
  });

  it("changes revision when CRM links change", () => {
    const donation = donationInput({
      updatedAt: "2026-05-21T00:00:00.000Z",
    });

    const queued = buildContributionDetail({
      donation,
      crmLinks: [
        {
          id: "link_parent",
          scope: "parent",
          allocationId: null,
          linkStatus: "queued",
          twentyRecordId: null,
          lastError: null,
        },
      ],
    });

    const failed = buildContributionDetail({
      donation,
      crmLinks: [
        {
          id: "link_parent",
          scope: "parent",
          allocationId: null,
          linkStatus: "failed",
          twentyRecordId: null,
          lastError: "Twenty rejected the parent record.",
        },
      ],
    });

    expect(failed.revision).not.toBe(queued.revision);
  });
});
