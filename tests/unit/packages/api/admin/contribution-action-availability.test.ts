import { describe, expect, it } from "vitest";

import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

function availabilityFor(
  entries: ReturnType<typeof buildContributionActionAvailability>,
  actionType: string,
) {
  const entry = entries.find((item) => item.actionType === actionType);

  if (!entry) {
    throw new Error(`No availability entry for ${actionType}`);
  }

  return entry;
}

describe("admin/contribution-operations/action-availability", () => {
  it.each(["completed", "failed"])(
    "blocks staged-gift workflow actions without suggesting a second entry for a %s payment",
    (paymentStatus) => {
      const entries = buildContributionActionAvailability({
        stagedGift: null,
        paymentStatus,
      });

      for (const action of ["approve_staged_gift", "resend_receipt"]) {
        const entry = availabilityFor(entries, action);
        expect(entry.available).toBe(false);
        expect(entry.blockedReason).toMatch(/no finance review record/i);
        expect(entry.nextStep).toMatch(/gift record is valid and read-only/i);
        expect(entry.nextStep).not.toMatch(/import|create|staged gift/i);
      }
    },
  );

  it("computes staged-gift action availability from workflow state", () => {
    const reviewable = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "needs_review",
        receiptStatus: "pending",
      },
      paymentStatus: "completed",
    });

    expect(availabilityFor(reviewable, "approve_staged_gift")).toMatchObject({
      available: true,
      blockedReason: null,
      nextStep: null,
    });
    expect(availabilityFor(reviewable, "resend_receipt").available).toBe(false);

    const failed = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "failed",
        receiptStatus: "pending",
      },
      paymentStatus: "completed",
    });

    expect(availabilityFor(failed, "approve_staged_gift").available).toBe(
      false,
    );
  });

  it("does not offer a receipt for a paid legacy gift with a staged record", () => {
    const actions = buildContributionActionAvailability({
      stagedGift: {
        id: "legacy",
        status: "received",
        receiptStatus: "pending",
      },
      paymentStatus: "completed",
      isLineBasedGift: false,
    });

    expect(availabilityFor(actions, "resend_receipt")).toMatchObject({
      available: false,
      blockedReason: "Receipts cannot be sent for gifts in the older format.",
    });
  });

  it("blocks receipt sends for suppressed receipts and uncompleted payments", () => {
    const suppressed = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "suppressed",
      },
      paymentStatus: "completed",
    });

    const suppressedEntry = availabilityFor(suppressed, "resend_receipt");
    expect(suppressedEntry.available).toBe(false);
    expect(suppressedEntry.blockedReason).toMatch(/suppressed/i);

    const pendingPayment = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: "pending",
      },
      paymentStatus: "pending",
    });

    const pendingEntry = availabilityFor(pendingPayment, "resend_receipt");
    expect(pendingEntry.available).toBe(false);
    expect(pendingEntry.blockedReason).toMatch(/not completed/i);
  });

  it("normalizes provider success aliases for receipt availability", () => {
    for (const paymentStatus of ["succeeded", "success"]) {
      const entries = buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status: "posted",
          receiptStatus: "sent",
        },
        paymentStatus,
        isLineBasedGift: true,
        refund: {
          amountCents: 1200,
          refundedAmountCents: 0,
          hasProviderCharge: true,
        },
      });

      expect(availabilityFor(entries, "resend_receipt").available).toBe(true);
    }
  });

  it("blocks legacy direct refund on non-posted and legacy gifts with posted-gift guidance (AL-2681)", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: null,
      paymentStatus: "completed",
      refund: {
        amountCents: 1200,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    });

    const refundEntry = availabilityFor(entries, "refund");
    expect(refundEntry.available).toBe(false);
    expect(refundEntry.blockedReason).toMatch(/retired/i);
    expect(refundEntry.nextStep).toMatch(/Posted gift requests/i);
  });

  it("blocks all seven legacy correction action types with clear guidance across legacy, unposted, and posted gifts", () => {
    const sevenCorrectionTypes = [
      "amount_correction",
      "designation_correction",
      "fund_correction",
      "allocation_correction",
      "receipt_correction",
      "statement_correction",
      "payment_state_correction",
    ] as const;

    const legacyEntries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-legacy",
        status: "posted",
        receiptStatus: "sent",
      },
      paymentStatus: "completed",
      isLineBasedGift: false,
      isPostedLineBasedGift: false,
    });

    const unpostedEntries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-unposted",
        status: "needs_review",
        receiptStatus: "pending",
      },
      paymentStatus: "completed",
      isLineBasedGift: true,
      isPostedLineBasedGift: false,
    });

    const postedEntries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-posted",
        status: "posted",
        receiptStatus: "sent",
      },
      paymentStatus: "completed",
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
    });

    for (const actionType of sevenCorrectionTypes) {
      const legacyEntry = availabilityFor(legacyEntries, actionType);
      expect(legacyEntry.available).toBe(false);
      expect(legacyEntry.blockedReason).toMatch(/retired/i);
      expect(legacyEntry.nextStep).toMatch(/Posted gift requests/i);

      const unpostedEntry = availabilityFor(unpostedEntries, actionType);
      expect(unpostedEntry.available).toBe(false);
      expect(unpostedEntry.blockedReason).toMatch(/allocation review/i);
      expect(unpostedEntry.nextStep).toMatch(/allocation review/i);

      const postedEntry = availabilityFor(postedEntries, actionType);
      expect(postedEntry.available).toBe(false);
      expect(postedEntry.blockedReason).toMatch(/Posted gift requests/i);
      expect(postedEntry.nextStep).toMatch(/Posted gift requests/i);
    }
  });

  it("labels every entry with the policy risk level", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: null,
      paymentStatus: "completed",
    });

    for (const entry of entries) {
      expect(["low", "medium", "high"]).toContain(entry.riskLevel);
    }
  });

  describe("refund availability basis in the detail read model", () => {
    function detailDonation(
      overrides: Partial<ContributionDetailInput["donation"]> = {},
    ): ContributionDetailInput["donation"] {
      return {
        id: "donation-1",
        tenantId: "tenant-1",
        donorId: null,
        missionaryId: null,
        fundId: null,
        amount: 5000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_1",
        stripeChargeId: "ch_1",
        giftDate: "2026-06-01",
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
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
        ...overrides,
      };
    }

    function refundEntryFor(
      detail: ReturnType<typeof buildContributionDetail>,
    ) {
      const entry = detail.actionAvailability.find(
        (item) => item.actionType === "refund",
      );

      if (!entry) {
        throw new Error("No refund availability entry.");
      }

      return entry;
    }

    it("blocks fully refunded gifts even when an adjustment raised the effective amount", () => {
      // Original charge 50.00 fully refunded; a later amount correction
      // raised the effective amount to 100.00. The provider can still only
      // refund what it charged, so refund must stay blocked.
      const detail = buildContributionDetail({
        donation: detailDonation({
          status: "refunded",
          refundAmount: 5000,
          refundedAt: "2026-06-02T00:00:00.000Z",
        }),
        adjustments: [
          {
            id: "adjustment-1",
            adjustmentType: "amount_correction",
            status: "applied",
            effectiveValues: { amountCents: 10_000 },
            reason: "Recorded amount was wrong",
            actorProfileId: null,
            sourceSurface: "api",
            createdAt: "2026-06-03T00:00:00.000Z",
          },
        ],
      });

      const entry = refundEntryFor(detail);
      expect(entry.available).toBe(false);
      expect(entry.blockedReason).toMatch(/already fully refunded/i);
    });

    it("blocks partially refunded legacy gifts with retired guidance instead of advertising a 410 refund button", () => {
      const detail = buildContributionDetail({
        donation: detailDonation({
          refundAmount: 2000,
          refundedAt: "2026-06-02T00:00:00.000Z",
        }),
        adjustments: [
          {
            id: "adjustment-1",
            adjustmentType: "amount_correction",
            status: "applied",
            effectiveValues: { amountCents: 1000 },
            reason: "Recorded amount was wrong",
            actorProfileId: null,
            sourceSurface: "api",
            createdAt: "2026-06-03T00:00:00.000Z",
          },
        ],
      });

      const refundEntry = refundEntryFor(detail);
      expect(refundEntry.available).toBe(false);
      expect(refundEntry.blockedReason).toMatch(/retired/i);
      expect(refundEntry.nextStep).toMatch(/Posted gift requests/i);
    });
  });
});

describe("approve availability for a gift with no linked donor (ISM-20)", () => {
  const DONOR_REQUIRED_REASON = /needs a linked donor before it can be posted/i;

  it.each(["received", "needs_review"])(
    "blocks approval of a %s staged gift whose donor is not linked",
    (status) => {
      const entries = buildContributionActionAvailability({
        stagedGift: { id: "staged-1", status, receiptStatus: "pending" },
        donorId: null,
        paymentStatus: "completed",
      });

      const approve = availabilityFor(entries, "approve_staged_gift");
      expect(approve.available).toBe(false);
      expect(approve.blockedReason).toMatch(DONOR_REQUIRED_REASON);
      expect(approve.nextStep).toMatch(/use Link donor to link this gift/i);
    },
  );

  it("still offers approval once the gift has a linked donor", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "needs_review",
        receiptStatus: "pending",
      },
      donorId: "donor-1",
      paymentStatus: "completed",
    });

    expect(availabilityFor(entries, "approve_staged_gift")).toMatchObject({
      available: true,
      blockedReason: null,
      nextStep: null,
    });
  });

  it("derives the block from the donation's donor in the detail read model", () => {
    const donation = (
      donorId: string | null,
    ): ContributionDetailInput["donation"] => ({
      id: "donation-guest",
      tenantId: "tenant-1",
      donorId,
      missionaryId: null,
      fundId: null,
      amount: 5000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: "pi_guest",
      stripeChargeId: "ch_guest",
      giftDate: "2026-06-01",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: "2026-06-01T00:00:00.000Z",
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });

    const stagedGift: ContributionDetailInput["stagedGift"] = {
      id: "staged-guest",
      status: "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: "2026-06-01T00:00:00.000Z",
      holds: [],
    };

    const unlinked = buildContributionDetail({
      donation: donation(null),
      stagedGift,
    });

    const blocked = availabilityFor(
      unlinked.actionAvailability,
      "approve_staged_gift",
    );

    expect(blocked.available).toBe(false);
    expect(blocked.blockedReason).toMatch(DONOR_REQUIRED_REASON);

    const linked = buildContributionDetail({
      donation: donation("donor-1"),
      stagedGift,
    });

    expect(
      availabilityFor(linked.actionAvailability, "approve_staged_gift")
        .available,
    ).toBe(true);
  });
});

describe("approve availability for a line-based gift whose date is not resolved yet (AL-2671 FR-01)", () => {
  const ZONE_MISSING_REASON =
    /date cannot be set yet because its legal entity has no tax time zone/i;

  const PAYMENT_TIME_UNKNOWN_REASON =
    /date cannot be set because no payment record says when it was paid/i;

  function approveFor(
    stagedGift: {
      giftDate: string | null;
      paidAt: string | null;
      status?: string;
    },
    isLineBasedGift = true,
  ) {
    return availabilityFor(
      buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status: stagedGift.status ?? "needs_review",
          receiptStatus: "pending",
          giftDate: stagedGift.giftDate,
          paidAt: stagedGift.paidAt,
        },
        donorId: "donor-1",
        paymentStatus: "completed",
        isLineBasedGift,
      }),
      "approve_staged_gift",
    );
  }

  it.each(["received", "needs_review"])(
    "blocks approval of a %s paid gift until its legal entity has a tax time zone, and says where to set it",
    (status) => {
      const approve = approveFor({
        giftDate: null,
        paidAt: "2027-01-01T07:30:00+00:00",
        status,
      });

      expect(approve.available).toBe(false);
      expect(approve.blockedReason).toMatch(ZONE_MISSING_REASON);
      expect(approve.nextStep).toMatch(/payments settings/i);
      expect(approve.nextStep).toMatch(/own payment time/i);
    },
  );

  it("blocks approval when no payment record gives the payment time", () => {
    const approve = approveFor({ giftDate: null, paidAt: null });

    expect(approve.available).toBe(false);
    expect(approve.blockedReason).toMatch(PAYMENT_TIME_UNKNOWN_REASON);
    expect(approve.nextStep).toMatch(/payment provider/i);
  });

  it("offers approval once the gift is dated", () => {
    expect(
      approveFor({
        giftDate: "2026-12-31",
        paidAt: "2027-01-01T07:30:00+00:00",
      }),
    ).toMatchObject({ available: true, blockedReason: null, nextStep: null });
  });

  it("leaves a legacy gift's approval as it was, since its date is not resolved at payment", () => {
    expect(approveFor({ giftDate: null, paidAt: null }, false)).toMatchObject({
      available: true,
    });
  });

  it("keeps the donor block first, as the posting command checks the donor before the date", () => {
    const approve = availabilityFor(
      buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status: "needs_review",
          receiptStatus: "pending",
          giftDate: null,
          paidAt: "2027-01-01T07:30:00+00:00",
        },
        donorId: null,
        paymentStatus: "completed",
        isLineBasedGift: true,
      }),
      "approve_staged_gift",
    );

    expect(approve.blockedReason).toMatch(/needs a linked donor/i);
  });

  it("derives the block from the staged gift's date and payment time in the detail read model", () => {
    const donation: ContributionDetailInput["donation"] = {
      id: "donation-undated",
      tenantId: "tenant-1",
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 5000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: "pi_undated",
      stripeChargeId: "ch_undated",
      giftDate: "2026-12-31",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: "2027-01-01T07:30:00.000Z",
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      intakeFormat: "line_based",
      createdAt: "2027-01-01T07:29:00.000Z",
      updatedAt: "2027-01-01T07:30:00.000Z",
    };

    const stagedGift = (
      giftDate: string | null,
    ): ContributionDetailInput["stagedGift"] => ({
      id: "staged-undated",
      status: "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: "2027-01-01T07:30:00.000Z",
      holds: [],
      giftDate,
      paidAt: "2027-01-01T07:30:00+00:00",
    });

    const undated = buildContributionDetail({
      donation,
      stagedGift: stagedGift(null),
    });

    expect(
      availabilityFor(undated.actionAvailability, "approve_staged_gift")
        .blockedReason,
    ).toMatch(ZONE_MISSING_REASON);

    const dated = buildContributionDetail({
      donation,
      stagedGift: stagedGift("2026-12-31"),
    });

    expect(
      availabilityFor(dated.actionAvailability, "approve_staged_gift")
        .available,
    ).toBe(true);
  });
});

describe("admin/contribution-operations/catalog receipt send eligibility", () => {
  it("is the same rule the resend_receipt availability entry applies", async () => {
    const { getContributionReceiptSendBlock } =
      await import("../../../../../packages/api/src/admin/contribution-operations/catalog");

    const cases = [
      { receiptStatus: "pending", paymentStatus: "completed" },
      { receiptStatus: "pending", paymentStatus: "succeeded" },
      { receiptStatus: "pending", paymentStatus: "pending" },
      { receiptStatus: "pending", paymentStatus: "processing" },
      { receiptStatus: "sent", paymentStatus: "refunded" },
      { receiptStatus: "suppressed", paymentStatus: "completed" },
    ];

    for (const input of cases) {
      const entry = availabilityFor(
        buildContributionActionAvailability({
          stagedGift: {
            id: "staged-1",
            status: "posted",
            receiptStatus: input.receiptStatus,
          },
          paymentStatus: input.paymentStatus,
        }),
        "resend_receipt",
      );

      const block = getContributionReceiptSendBlock(input);
      expect(block === null).toBe(entry.available);
      expect(block?.blockedReason ?? null).toBe(entry.blockedReason);
      expect(block?.nextStep ?? null).toBe(entry.nextStep);
    }

    expect(
      getContributionReceiptSendBlock({
        receiptStatus: "pending",
        paymentStatus: "pending",
      })?.blockedReason,
    ).toBe("The payment is not completed yet.");
  });
});

describe("posted line-based gift availability guidance", () => {
  it("keeps legacy refund and correction executors blocked while directing eligible staff to Posted gift requests instead of waiting for a future release", async () => {
    const { buildInlineContributionActions } =
      await import("../../../../../packages/api/src/admin/contribution-operations/inline-actions");

    const { buildCorrectionActionAvailability } =
      await import("../../../../../packages/api/src/admin/contribution-operations/viewer-action-availability");

    const availability = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-posted-1",
        status: "posted",
        receiptStatus: "sent",
      },
      paymentStatus: "completed",
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    });

    const refund = availabilityFor(availability, "refund");
    expect(refund.available).toBe(false);
    expect(refund.blockedReason).toMatch(/Posted gift requests/i);
    expect(refund.blockedReason).not.toMatch(/not available yet|release/i);
    expect(refund.nextStep).toMatch(/Posted gift requests/i);
    expect(refund.nextStep).not.toMatch(/wait for/i);

    const corrections = buildCorrectionActionAvailability({
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
    });

    for (const entry of corrections) {
      expect(entry.available).toBe(false);
      expect(entry.blockedReason).toMatch(/Posted gift requests/i);
      expect(entry.blockedReason).not.toMatch(/not available yet|release/i);
      expect(entry.nextStep).toMatch(/Posted gift requests/i);
      expect(entry.nextStep).not.toMatch(/wait for/i);
    }

    const inline = buildInlineContributionActions({
      availability,
      viewerCapabilities: [
        "contributions.request_corrections",
        "contributions.run_refunds",
      ],
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
    });

    for (const actionType of [
      "refund",
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = inline.entries.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, actionType).toBe(false);
      expect(entry?.blockedReason, actionType).toMatch(/Posted gift requests/i);
      expect(entry?.nextStep, actionType).toMatch(/Posted gift requests/i);
    }
  });

  it("communicates the actual refund ineligibility reason on posted line-based gifts that cannot be refunded", async () => {
    const { buildInlineContributionActions } =
      await import("../../../../../packages/api/src/admin/contribution-operations/inline-actions");

    const offline = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-offline",
        status: "posted",
        receiptStatus: "sent",
      },
      paymentStatus: "completed",
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 0,
        hasProviderCharge: false,
      },
    });

    const offlineRefund = availabilityFor(offline, "refund");
    expect(offlineRefund).toMatchObject({
      available: false,
      blockedReason:
        "This gift has no payment provider charge to refund against.",
    });
    expect(offlineRefund.nextStep).toMatch(/Posted gift requests/i);

    const fullyRefunded = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-refunded",
        status: "posted",
        receiptStatus: "sent",
      },
      paymentStatus: "refunded",
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 10_000,
        hasProviderCharge: true,
      },
    });

    expect(availabilityFor(fullyRefunded, "refund")).toMatchObject({
      available: false,
      blockedReason: "This gift is already fully refunded.",
    });

    const uncompleted = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-processing",
        status: "posted",
        receiptStatus: "pending",
      },
      paymentStatus: "processing",
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    });

    expect(availabilityFor(uncompleted, "refund")).toMatchObject({
      available: false,
      blockedReason: "Only completed payments can be refunded.",
    });

    const inlineOffline = buildInlineContributionActions({
      availability: offline,
      viewerCapabilities: [
        "contributions.request_corrections",
        "contributions.run_refunds",
      ],
      isLineBasedGift: true,
      isPostedLineBasedGift: true,
    });

    expect(
      inlineOffline.entries.find((entry) => entry.actionType === "refund")
        ?.blockedReason,
    ).toBe("This gift has no payment provider charge to refund against.");
  });

  describe("an unposted line-based gift whose whole amount went back", () => {
    const closedReason =
      "This gift is closed: its whole amount went back before posting.";

    const closedNextStep =
      "No action is left on it. Its history and holds stay as a record.";

    const buildFor = (status: string, refundedAmountCents = 0) =>
      buildContributionActionAvailability({
        stagedGift: { id: "staged-1", status, receiptStatus: "pending" },
        paymentStatus: "completed",
        isLineBasedGift: true,
        isPostedLineBasedGift: false,
        refund: {
          amountCents: 10_000,
          refundedAmountCents,
          hasProviderCharge: true,
        },
      });

    it.each([
      ["refunded", 10_000],
      ["voided", 0],
      ["voided", 4000],
    ] as const)(
      "on a %s gift (refunded %d) blocks approve, receipt and refund with one closed reason",
      (status, refunded) => {
        const entries = buildFor(status, refunded);

        for (const actionType of [
          "approve_staged_gift",
          "resend_receipt",
          "refund",
        ]) {
          const entry = availabilityFor(entries, actionType);
          expect(entry.available).toBe(false);
          expect(entry.blockedReason).toBe(closedReason);
          expect(entry.nextStep).toBe(closedNextStep);
        }
      },
    );

    it("keeps a reopened gift in review on its usual answers", () => {
      const entries = buildFor("needs_review", 4000);

      expect(availabilityFor(entries, "approve_staged_gift").available).toBe(
        true,
      );
      expect(availabilityFor(entries, "resend_receipt").blockedReason).toMatch(
        /until it is approved and posted/i,
      );
      expect(availabilityFor(entries, "refund").blockedReason).toMatch(
        /direct legacy refunds are retired/i,
      );
    });

    it("keeps a legacy gift's answers when its staged status is voided", () => {
      const entries = buildContributionActionAvailability({
        stagedGift: { id: "staged-1", status: "voided", receiptStatus: "sent" },
        paymentStatus: "completed",
        refund: {
          amountCents: 10_000,
          refundedAmountCents: 0,
          hasProviderCharge: true,
        },
      });

      expect(
        availabilityFor(entries, "approve_staged_gift").blockedReason,
      ).toMatch(/current workflow state: voided/i);
      expect(availabilityFor(entries, "refund").blockedReason).toMatch(
        /direct legacy refunds are retired/i,
      );
    });
  });
});

describe("donor relink availability for an unlinked unposted line-based gift (ISM-20)", () => {
  it.each(["received", "needs_review"])(
    "offers donor relink on a %s line-based staged gift with no linked donor",
    (status) => {
      const entries = buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status,
          receiptStatus: "pending",
          giftDate: "2026-12-01",
          paidAt: "2026-12-01T07:00:00+00:00",
        },
        donorId: null,
        paymentStatus: "completed",
        isLineBasedGift: true,
      });

      expect(availabilityFor(entries, "donor_relink")).toEqual({
        actionType: "donor_relink",
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "high",
      });
    },
  );

  it("names Link donor in the approval block's next step", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: null,
        giftDate: "2026-12-01",
        paidAt: "2026-12-01T07:00:00+00:00",
      },
      donorId: null,
      paymentStatus: "completed",
      isLineBasedGift: true,
    });

    expect(availabilityFor(entries, "approve_staged_gift").nextStep).toMatch(
      /link donor/i,
    );
  });

  it.each([
    {
      name: "a gift that already has a donor",
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: null,
        giftDate: "2026-12-01",
        paidAt: "2026-12-01T07:00:00+00:00",
      },
      donorId: "donor-1",
      isLineBasedGift: true,
    },
    {
      name: "a gift whose donor link is not known",
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: null,
        giftDate: "2026-12-01",
        paidAt: "2026-12-01T07:00:00+00:00",
      },
      donorId: undefined,
      isLineBasedGift: true,
    },
    {
      name: "a posted gift",
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "sent",
        giftDate: "2026-12-01",
        paidAt: "2026-12-01T07:00:00+00:00",
      },
      donorId: null,
      isLineBasedGift: true,
    },
    {
      name: "a gift with no staged gift",
      stagedGift: null,
      donorId: null,
      isLineBasedGift: true,
    },
    {
      name: "a legacy (pre-line-based) gift",
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: null,
      },
      donorId: null,
      isLineBasedGift: false,
    },
  ])(
    "does not offer donor relink on $name",
    ({ stagedGift, donorId, isLineBasedGift }) => {
      const entries = buildContributionActionAvailability({
        stagedGift,
        donorId,
        paymentStatus: "completed",
        isLineBasedGift,
      });

      expect(entries.some((entry) => entry.actionType === "donor_relink")).toBe(
        false,
      );
    },
  );
});
