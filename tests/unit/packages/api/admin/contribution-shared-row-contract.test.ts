import { describe, expect, it, vi } from "vitest";

import {
  buildSharedContributionRowFields,
  deriveSharedRecurringLinkState,
  formatSharedContributionAmount,
  isSharedReceiptSuppressed,
  SHARED_CRM_POST_STATUS_LABELS,
  SHARED_CORRECTION_STATE_LABELS,
  SHARED_PAYMENT_STATUS_LABELS,
  SHARED_RECEIPT_STATUS_LABELS,
  SHARED_REFUND_STATE_LABELS,
} from "../../../../../packages/api/src/admin/contribution-shared/row-contract";

function makeDonation(
  overrides: Partial<{
    id: string;
    donor_id: string | null;
    missionary_id: string | null;
    fund_id: string | null;
    amount: number;
    currency: string;
    status: string | null;
    gift_date: string | null;
    refund_amount: number;
    refunded_at: string | null;
    created_at: string;
    updated_at: string;
  }> = {},
) {
  return {
    id: "donation-1",
    donor_id: "donor-1",
    missionary_id: null,
    fund_id: "fund-1",
    amount: 25_000,
    currency: "usd",
    status: "completed",
    gift_date: "2026-04-08",
    refund_amount: 0,
    refunded_at: null,
    created_at: "2026-04-08T10:00:00.000Z",
    updated_at: "2026-04-08T12:00:00.000Z",
    ...overrides,
  };
}

describe("admin/contribution-shared/row-contract", () => {
  it("derives the shared overlapping row fields from raw contribution data", () => {
    const shared = buildSharedContributionRowFields({
      donation: makeDonation(),
      donor: {
        id: "donor-1",
        name: "Alice Johnson",
        email: "alice@example.com",
      },
      profile: null,
      fund: { id: "fund-1", name: "Clean Water Initiative" },
      missionary: { id: "missionary-1", display_name: "John Martinez" },
      stagedGift: {
        id: "staged-1",
        status: "posted",
        crm_post_status: "posted",
      },
    });

    expect(shared).toEqual({
      donationId: "donation-1",
      amountCents: 25_000,
      currencyCode: "USD",
      giftDate: "2026-04-08",
      donorId: "donor-1",
      donorName: "Alice Johnson",
      designationSummary: {
        fundId: "fund-1",
        fundName: "Clean Water Initiative",
        missionaryId: "missionary-1",
        missionaryName: "John Martinez",
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "unavailable",
      crmPostStatus: "posted",
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "none",
      recurringLinkState: "none",
    });
  });

  it.each([
    [{ pledge_id: "pledge-1", is_recurring: true }, "agreement_linked"],
    [{ pledge_id: "pledge-1", is_recurring: false }, "agreement_linked"],
    [{ intake_format: "line_based", is_recurring: true }, "agreement_linked"],
    [{ intake_format: "line_based", is_recurring: false }, "none"],
    [{ intake_format: "line_based", is_recurring: null }, "none"],
    [
      {
        intake_format: "line_based",
        is_recurring: true,
        commitment_linked: true,
      },
      "agreement_linked",
    ],
    [
      {
        intake_format: "line_based",
        is_recurring: true,
        commitment_linked: false,
      },
      "provider_only",
    ],
    [
      {
        intake_format: "line_based",
        is_recurring: true,
        commitment_linked: null,
      },
      "agreement_linked",
    ],
    [
      {
        intake_format: "line_based",
        is_recurring: false,
        commitment_linked: true,
      },
      "none",
    ],
    [{ intake_format: "legacy_header", is_recurring: true }, "provider_only"],
    [{ intake_format: null, is_recurring: true }, "provider_only"],
    [{ is_recurring: true }, "provider_only"],
    [{ recurring_interval: "month" }, "provider_only"],
    [{ intake_format: "legacy_header", is_recurring: false }, "none"],
    [{}, "none"],
  ])("reads the recurring link state of %j as %s", (donation, state) => {
    expect(deriveSharedRecurringLinkState(donation)).toBe(state);
  });

  it("derives missionary identity from a missionary fund when no missionary input is given", () => {
    const shared = buildSharedContributionRowFields({
      donation: makeDonation({ fund_id: "fund-2", missionary_id: null }),
      donor: null,
      profile: null,
      fund: {
        id: "fund-2",
        name: "Martinez Family Support",
        missionary_id: "missionary-1",
        missionary_name: "John Martinez",
      },
      missionary: null,
      stagedGift: null,
    });

    expect(shared.designationSummary).toMatchObject({
      fundId: "fund-2",
      fundName: "Martinez Family Support",
      missionaryId: "missionary-1",
      missionaryName: "John Martinez",
    });
  });

  it("keeps fallback missionary id and name consistent when donation and fund missionaries differ", () => {
    const shared = buildSharedContributionRowFields({
      donation: makeDonation({
        fund_id: "fund-2",
        missionary_id: "donation-missionary-123",
      }),
      donor: null,
      profile: null,
      fund: {
        id: "fund-2",
        name: "Martinez Family Support",
        missionary_id: "fund-missionary-999",
        missionary_name: "Fund Missionary Name",
      },
      missionary: null,
      stagedGift: null,
    });

    // Id resolves from the donation; the name must never come from a different missionary.
    expect(shared.designationSummary.missionaryId).toBe(
      "donation-missionary-123",
    );
    expect(shared.designationSummary.missionaryName).toBeNull();
  });

  it("falls back to No fund and Anonymous donor, and never makes up a gift date", () => {
    const shared = buildSharedContributionRowFields({
      donation: makeDonation({
        donor_id: null,
        fund_id: null,
        gift_date: null,
      }),
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
    });

    expect(shared.designationSummary.fundName).toBe("No fund");
    expect(shared.designationSummary.fundId).toBeNull();
    expect(shared.giftDate).toBe("");
    expect(shared.donorName).toBe("Anonymous");
    expect(shared.receiptStatus).toBe("unavailable");
    expect(shared.crmPostStatus).toBeNull();
  });

  it("derives partial and full refund states from refund amounts", () => {
    const base = {
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
    };

    const partial = buildSharedContributionRowFields({
      ...base,
      donation: makeDonation({ refund_amount: 10_000 }),
    });

    expect(partial.refundState).toBe("partial_refund");
    expect(partial.refundedAmountCents).toBe(10_000);

    const full = buildSharedContributionRowFields({
      ...base,
      donation: makeDonation({ refund_amount: 25_000, status: "refunded" }),
    });

    expect(full.refundState).toBe("refunded");
    expect(full.paymentStatus).toBe("refunded");

    const fullyRefundedStaleStatus = buildSharedContributionRowFields({
      ...base,
      donation: makeDonation({ refund_amount: 25_000, status: "completed" }),
    });

    expect(fullyRefundedStaleStatus.refundState).toBe("refunded");
    expect(fullyRefundedStaleStatus.paymentStatus).toBe("refunded");
  });

  it.each([
    [7500, 7500, "partial_refund", "completed"],
    [7500, 8000, "partial_refund", "completed"],
    [15_000, 10_000, "refunded", "refunded"],
    [7500, 0, "none", "completed"],
  ] as const)(
    "uses the original charge for refund truth with corrected %i and refunded %i",
    (amount, refunded, refundState, paymentStatus) => {
      const row = buildSharedContributionRowFields({
        donation: makeDonation({ amount, refund_amount: refunded }),
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: null,
        refundBasis: { originalAmountCents: 10_000 },
      });

      expect(row.refundState).toBe(refundState);
      expect(row.paymentStatus).toBe(paymentStatus);
      expect(row.amountCents).toBe(amount);
      expect(row.refundedAmountCents).toBe(refunded);
    },
  );

  it("refuses to call a $60 refund partial without the posted correction total", () => {
    const read = (refunded: number) =>
      buildSharedContributionRowFields({
        donation: makeDonation({ amount: 0, refund_amount: refunded }),
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: null,
        refundBasis: { originalAmountCents: 10_000, correctionCents: null },
        isPosted: true,
      });

    expect(read(0).refundState).toBe("none");
    expect(() => read(6000)).toThrow(
      "The corrected gift amount is unavailable.",
    );
  });

  it.each([
    [0, 8000, -2000, "refunded", "refunded"],
    [2000, 10_000, 2000, "partial_refund", "completed"],
    [0, 5000, -2000, "partial_refund", "reversed"],
    [0, 10_000, undefined, "refunded", "refunded"],
  ] as const)(
    "FR-144: judges the refund of a posted gift of 10,000 by its corrected amount: %i left, %i refunded, corrected by %s",
    (amount, refunded, correctionCents, refundState, paymentStatus) => {
      const row = buildSharedContributionRowFields({
        donation: makeDonation({ amount, refund_amount: refunded }),
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: null,
        isPosted: true,
        refundBasis: { originalAmountCents: 10_000, correctionCents },
      });

      expect(row).toMatchObject({ refundState, paymentStatus });
    },
  );

  it("derives correction state from correction record statuses", () => {
    const base = {
      donation: makeDonation(),
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
    };

    expect(
      buildSharedContributionRowFields({
        ...base,
        corrections: [{ status: "applied" }, { status: "pending" }],
      }).correctionState,
    ).toBe("pending");

    expect(
      buildSharedContributionRowFields({
        ...base,
        corrections: [{ status: "applied" }, { status: "voided" }],
      }).correctionState,
    ).toBe("applied");

    expect(
      buildSharedContributionRowFields({
        ...base,
        corrections: [{ status: "failed" }],
      }).correctionState,
    ).toBe("none");
  });

  it("exposes one shared status vocabulary and amount formatting", () => {
    expect(SHARED_PAYMENT_STATUS_LABELS).toEqual({
      completed: "Completed",
      pending: "Pending",
      failed: "Failed",
      refunded: "Refunded",
      reversed: "Reversed",
    });
    expect(SHARED_RECEIPT_STATUS_LABELS).toEqual({
      sent: "Sent",
      // Distinct from the gift's "Pending" payment status shown beside it.
      pending: "Queued",
      failed: "Failed",
      not_sent: "Not sent",
      unavailable: "Unavailable",
    });
    expect(SHARED_CRM_POST_STATUS_LABELS).toEqual({
      not_required: "Not required",
      queued: "Queued",
      posted: "Posted",
      failed: "Failed",
      blocked: "Blocked",
    });
    expect(SHARED_REFUND_STATE_LABELS).toEqual({
      none: "No refund",
      partial_refund: "Partially refunded",
      refunded: "Refunded",
    });
    expect(SHARED_CORRECTION_STATE_LABELS).toEqual({
      none: "No corrections",
      pending: "Correction pending",
      applied: "Correction applied",
    });

    expect(formatSharedContributionAmount(25_000, "USD")).toBe("$250.00");
    expect(formatSharedContributionAmount(123_456, "USD")).toBe("$1,234.56");
  });

  it("reuses formatters across gifts, currency casing and the USD fallback", () => {
    for (const code of ["USD", "JPY", "KWD"]) {
      formatSharedContributionAmount(0, code);
    }

    using numberFormat = vi.spyOn(Intl, "NumberFormat");

    expect(formatSharedContributionAmount(123_456, "jPy")).toBe("¥123,456");
    expect(formatSharedContributionAmount(-1, "kwd")).toBe("-KWD\u00A00.001");
    expect(formatSharedContributionAmount(199, "")).toBe("$1.99");
    expect(formatSharedContributionAmount(-0, "uSd")).toBe("-$0.00");
    expect(numberFormat).not.toHaveBeenCalled();
  });

  it.each([
    [Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.90"],
    [Number.MIN_SAFE_INTEGER, "-$90,071,992,547,409.90"],
  ] as const)(
    "preserves numeric division by 100 for %i cents",
    (cents, label) => {
      expect(formatSharedContributionAmount(cents, "USD")).toBe(label);
    },
  );

  it.each([" USD", "USD ", "U\u017FD", "US", "US1"])(
    "rejects invalid currency %j even when USD is cached",
    (code) => {
      formatSharedContributionAmount(100, "USD");
      expect(() => formatSharedContributionAmount(100, code)).toThrow(
        RangeError,
      );
    },
  );

  it("evicts only the oldest of eight formatters after a valid new code", () => {
    const codes = ["EUR", "CAD", "AUD", "GBP", "CHF", "BRL", "CNY", "INR"];

    for (const code of codes) {
      formatSharedContributionAmount(100, code);
    }

    using numberFormat = vi.spyOn(Intl, "NumberFormat");

    expect(() => formatSharedContributionAmount(100, "bad!")).toThrow(
      RangeError,
    );
    expect(formatSharedContributionAmount(234, "EUR")).toBe("€2.34");
    expect(numberFormat).toHaveBeenCalledOnce();

    expect(formatSharedContributionAmount(321, "zzz")).toBe("ZZZ\u00A03.21");
    expect(formatSharedContributionAmount(200, "ZZZ")).toBe("ZZZ\u00A02.00");
    expect(formatSharedContributionAmount(105, "CAD")).toBe("CA$1.05");
    expect(numberFormat).toHaveBeenCalledTimes(2);

    expect(formatSharedContributionAmount(456, "EUR")).toBe("€4.56");
    expect(numberFormat).toHaveBeenCalledTimes(3);
  });

  it("marks a gift recorded outside Asym as one that gets no receipt, and leaves the mark off every other row", () => {
    const build = (recordedOutsideAsym: boolean) =>
      buildSharedContributionRowFields({
        donation: makeDonation(),
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: null,
        recordedOutsideAsym,
      });

    expect(build(true).receiptStatus).toBe("not_sent");
    expect(isSharedReceiptSuppressed(build(true))).toBe(true);
    expect(build(false)).not.toHaveProperty("receiptSuppressed");
    expect(isSharedReceiptSuppressed(build(false))).toBe(false);
  });

  it("marks posted balances as net of refunds only when requested while keeping the original refund basis", () => {
    const base = {
      donation: makeDonation({ amount: 6500, refund_amount: 1500 }),
      donor: null,
      profile: null,
      fund: null,
      missionary: null,
      stagedGift: null,
      refundBasis: { originalAmountCents: 10_000 },
    };

    const legacy = buildSharedContributionRowFields(base);
    expect(legacy).not.toHaveProperty("amountNetOfRefunds");
    expect(legacy.refundState).toBe("partial_refund");

    const posted = buildSharedContributionRowFields({
      ...base,
      amountNetOfRefunds: true,
    });

    expect(posted.amountNetOfRefunds).toBe(true);
    expect(posted.amountCents).toBe(6500);
    expect(posted.refundedAmountCents).toBe(1500);
    expect(posted.refundState).toBe("partial_refund");
    expect(posted.paymentStatus).toBe("completed");
  });

  describe("an unposted gift whose whole amount went back", () => {
    const buildClosed = (
      status: string,
      donation: Parameters<typeof makeDonation>[0] = {},
    ) =>
      buildSharedContributionRowFields({
        donation: makeDonation(donation),
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: {
          id: "staged-1",
          status,
          crm_post_status: null,
        },
      });

    it("reads reversed when a lost dispute closed it, with no refund", () => {
      const shared = buildClosed("voided", { refund_amount: 0 });

      expect(shared.paymentStatus).toBe("reversed");
      expect(shared.refundState).toBe("none");
      expect(shared.refundedAmountCents).toBe(0);
    });

    it("reads reversed when a lost dispute and a partial refund closed it, keeping the partial refund", () => {
      const shared = buildClosed("voided", { refund_amount: 5000 });

      expect(shared.paymentStatus).toBe("reversed");
      expect(shared.refundState).toBe("partial_refund");
      expect(shared.refundedAmountCents).toBe(5000);
    });

    it("reads refunded when refunds alone closed it", () => {
      const shared = buildClosed("refunded", { refund_amount: 25_000 });

      expect(shared.paymentStatus).toBe("refunded");
      expect(shared.refundState).toBe("refunded");
    });

    it("keeps an open or posted gift on its payment status", () => {
      expect(buildClosed("needs_review").paymentStatus).toBe("completed");
      expect(buildClosed("posted").paymentStatus).toBe("completed");
      expect(
        buildClosed("needs_review", { refund_amount: 5000 }).paymentStatus,
      ).toBe("completed");
    });
  });
});
