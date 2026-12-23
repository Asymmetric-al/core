import type { ContributionDetailAnswer } from "@asym/api/admin/contribution-operations/answers";

export function makeDetailPayload(
  donationId: string,
  donorName: string,
): ContributionDetailAnswer {
  const originalCents = 25_000;
  const effectiveCents = 20_000;
  const refundedCents = 5000;

  return {
    requestId: "req-detail-fixture",
    contribution: {
      id: donationId,
      tenantId: "tenant-1",
      revision: "2026-05-26T00:00:00.000Z#0",
      shared: {
        donationId,
        amountCents: effectiveCents,
        currencyCode: "USD",
        giftDate: "2026-05-26T00:00:00.000Z",
        donorId: "donor_1",
        donorName,
        designationSummary: {
          fundId: "fund_1",
          fundName: "General Fund",
          missionaryId: null,
          missionaryName: null,
          lineCount: 1,
        },
        paymentStatus: "completed",
        receiptStatus: "pending",
        crmPostStatus: null,
        refundState: "partial_refund",
        refundedAmountCents: refundedCents,
        correctionState: "none",
        recurringLinkState: "none",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: donorName,
        email: "donor@example.com",
        phoneNumbers: [],
        location: null,
        organization: null,
      },
      giver: { isAnonymous: false, withheld: false },
      gift: {
        date: "2026-05-26T00:00:00.000Z",
        createdAt: "2026-05-26T00:00:00.000Z",
        updatedAt: "2026-05-26T00:00:00.000Z",
        source: "online",
        campaignId: null,
        pledgeId: null,
      },
      amount: {
        value: effectiveCents,
        gross: effectiveCents,
        net: null,
        fee: null,
        taxDeductible: null,
        currency: "USD",
      },
      payment: {
        type: "one_time",
        method: "card",
        status: "completed",
        lastFour: null,
        stripe: {
          paymentIntentId: null,
          chargeId: null,
          refundIds: [],
          replayContext: null,
        },
      },
      designations: {
        lines: [
          {
            id: "line_1",
            amountCents: effectiveCents,
            currencyCode: "USD",
            fundId: "fund_1",
            fundName: "General Fund",
            fundType: "project",
            missionaryId: null,
            missionaryName: null,
            memo: null,
            restriction: null,
            correctionState: "none",
          },
        ],
        totalAmountCents: effectiveCents,
        reconcilesToGiftAmount: true,
        issues: [],
      },
      receipt: { status: "pending", statementStatus: null },
      refund: {
        status: "partial_refund",
        amount: refundedCents,
        refundedAt: null,
      },
      recurring: {
        isRecurring: false,
        interval: null,
        pledgeId: null,
        agreement: null,
        providerRecurrenceWithoutAgreement: false,
      },
      stagedGift: null,
      crm: {
        postStatus: null,
        twentyRecordId: null,
        parent: { status: null, twentyRecordId: null, lastError: null },
        designationRecords: [],
        failedScopes: [],
        adapterLimitation: null,
      },
      auditEvents: [],
      corrections: [],
      correctionRequests: [],
      actionAvailability: [],
      isLineBasedGift: false,
      isPostedLineBasedGift: false,
      providerProof: null,
      effective: {
        amountCents: effectiveCents,
        fundId: "fund_1",
        missionaryId: null,
        paymentStatus: "completed",
        changedFields: ["amountCents"],
        materiallyDiffers: true,
      },
      adjustments: [],
      // Original donation truth — the refund shell derives its figures from
      // this basis, never the adjusted effective amount (#265).
      original: {
        amountCents: originalCents,
        fundId: "fund_1",
        missionaryId: null,
        paymentStatus: "completed",
      },
      tasks: [],
      batches: [],
      donorVisible: {
        status: "Partially Refunded",
        historyUpdatedImmediately: true,
        amount: effectiveCents,
        currency: "USD",
      },
    },
  };
}
