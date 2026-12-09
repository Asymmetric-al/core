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
  it("blocks staged-gift workflow actions with clear reasons when no staged gift exists", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: null,
      paymentStatus: "completed",
    });

    const approveEntry = availabilityFor(entries, "approve_staged_gift");
    expect(approveEntry.available).toBe(false);
    expect(approveEntry.blockedReason).toMatch(/no staged gift/i);
    expect(approveEntry.nextStep).toMatch(/valid/i);

    const retryEntry = availabilityFor(entries, "retry_staged_gift");
    expect(retryEntry.available).toBe(false);
    expect(retryEntry.blockedReason).toMatch(
      /no longer an active product workflow/i,
    );
    expect(retryEntry.nextStep).toMatch(/historical evidence.*Asym/i);

    const receiptEntry = availabilityFor(entries, "resend_receipt");
    expect(receiptEntry.available).toBe(false);
    expect(receiptEntry.blockedReason).toMatch(/no staged gift/i);
    expect(receiptEntry.nextStep).toMatch(/valid/i);
  });

  it("computes staged-gift action availability from workflow state", () => {
    const reviewable = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "needs_review",
        receiptStatus: "pending",
        crmPostStatus: "queued",
      },
      paymentStatus: "completed",
    });

    expect(availabilityFor(reviewable, "approve_staged_gift")).toMatchObject({
      available: true,
      blockedReason: null,
      nextStep: null,
    });
    expect(availabilityFor(reviewable, "retry_staged_gift").available).toBe(
      false,
    );
    expect(
      availabilityFor(reviewable, "retry_staged_gift").blockedReason,
    ).toBeTruthy();
    expect(availabilityFor(reviewable, "resend_receipt").available).toBe(true);

    const failed = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "failed",
        receiptStatus: "pending",
        crmPostStatus: "failed",
      },
      paymentStatus: "completed",
    });

    expect(availabilityFor(failed, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
      nextStep: expect.stringMatching(/historical evidence.*Asym/i),
    });
    expect(availabilityFor(failed, "approve_staged_gift").available).toBe(
      false,
    );
  });

  it("fails closed when a posted gift reports a parent CRM failure", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [{ scope: "parent" }],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
      nextStep: expect.stringMatching(/historical evidence.*Asym/i),
    });
  });

  it("fails closed on a legacy posted scalar CRM failure", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "failed",
      },
      paymentStatus: "completed",
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
      nextStep: expect.stringMatching(/historical evidence.*Asym/i),
    });
  });

  it("keeps parent CRM retry unavailable while the provider-neutral workflow is missing", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "ready_to_post",
        receiptStatus: "sent",
        crmPostStatus: "posted",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [{ scope: "parent" }],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
    });
  });

  it("blocks designation-only retries until the route adapter supports them", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [
        { scope: "designation", allocationId: "allocation-1" },
      ],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
      nextStep: expect.stringMatching(/historical evidence.*Asym/i),
    });
  });

  it("keeps an independently failed staged-gift retry unavailable", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "failed",
        receiptStatus: "sent",
        crmPostStatus: "posted",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [
        { scope: "designation", allocationId: "allocation-1" },
      ],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
    });
  });

  it("keeps a paused ready-to-post gift visible but not retryable", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "ready_to_post",
        receiptStatus: "sent",
        crmPostStatus: "blocked",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
    });
  });

  it("keeps mixed CRM failures unavailable", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "ready_to_post",
        receiptStatus: "sent",
        crmPostStatus: "posted",
      },
      paymentStatus: "completed",
      crmPostFailedScopes: [
        { scope: "parent" },
        { scope: "designation", allocationId: "allocation-1" },
      ],
    });

    expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(
        /no longer an active product workflow/i,
      ),
    });
  });

  it.each(["refunded", "voided"])(
    "does not advertise a parent CRM retry from terminal %s state",
    (status) => {
      const entries = buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status,
          receiptStatus: "sent",
          crmPostStatus: "failed",
        },
        paymentStatus: "completed",
        crmPostFailedScopes: [{ scope: "parent" }],
      });

      expect(availabilityFor(entries, "retry_staged_gift")).toMatchObject({
        available: false,
        blockedReason: expect.stringMatching(
          /no longer an active product workflow/i,
        ),
        nextStep: expect.stringMatching(/historical evidence.*Asym/i),
      });
    },
  );

  it("blocks receipt sends for suppressed receipts and uncompleted payments", () => {
    const suppressed = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: "suppressed",
        crmPostStatus: "posted",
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
        crmPostStatus: "queued",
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
          crmPostStatus: "posted",
        },
        paymentStatus,
        refund: {
          amountCents: 12_00,
          refundedAmountCents: 0,
          hasProviderCharge: true,
        },
      });

      expect(availabilityFor(entries, "resend_receipt").available).toBe(true);
    }
  });

  it("advertises refund now that the shared route can execute it (AL-265)", () => {
    const entries = buildContributionActionAvailability({
      stagedGift: null,
      paymentStatus: "completed",
      refund: {
        amountCents: 12_00,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    });

    expect(availabilityFor(entries, "refund")).toMatchObject({
      available: true,
      blockedReason: null,
      nextStep: null,
    });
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

    it("keeps partially refunded gifts refundable when an adjustment lowered the effective amount", () => {
      // Original charge 50.00 with 20.00 refunded; a correction lowered the
      // effective amount to 10.00. The remaining 30.00 is still refundable
      // against the original provider charge.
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

      expect(refundEntryFor(detail).available).toBe(true);
    });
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
            crmPostStatus: null,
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
        crmPostStatus: "posted",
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
      providerPaymentIntentId: "pi_posted_1",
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
        crmPostStatus: "posted",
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
    expect(availabilityFor(offline, "refund")).toMatchObject({
      available: false,
      blockedReason:
        "This gift has no payment provider charge to refund against.",
      nextStep: expect.stringMatching(/Posted gift requests/i),
    });

    const fullyRefunded = buildContributionActionAvailability({
      stagedGift: {
        id: "staged-refunded",
        status: "posted",
        receiptStatus: "sent",
        crmPostStatus: "posted",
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
        crmPostStatus: "posted",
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
      providerPaymentIntentId: null,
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
});
