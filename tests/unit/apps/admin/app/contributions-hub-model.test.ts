import { describe, expect, it } from "vitest";

import type { ContributionGridRow as Contribution } from "@asym/api/admin/contributions/types";

import { makeMobileContribution } from "./contribution-mobile-fixture";
import {
  ASKED_TO_BE_ANONYMOUS,
  contributionAskedForAnonymity,
  contributionDonorDetail,
  contributionDonorLabel,
  effectiveContributionStatus,
  formatCurrencyAmounts,
  bulkReceiptRowsToSend,
  matchesContributionSearch,
  planBulkReceipt,
  summarizeContributions,
} from "../../../../../apps/admin/app/(app)/contributions/hub-model";

describe("matchesContributionSearch", () => {
  const gift = makeMobileContribution({
    donorName: "Priscilla Adeyemi",
    donorEmail: "priscilla@example.org",
    organizationName: "Okafor Family Trust",
    transactionId: "pi_3Nx81",
  });

  it("matches the donor email the placeholder promises, not only the name", () => {
    expect(matchesContributionSearch(gift, "priscilla@example")).toBe(true);
    expect(matchesContributionSearch(gift, "adeyemi")).toBe(true);
  });

  it("matches organization, fund and transaction id case-insensitively", () => {
    expect(matchesContributionSearch(gift, "okafor family")).toBe(true);
    expect(matchesContributionSearch(gift, "GENERAL fund")).toBe(true);
    expect(matchesContributionSearch(gift, "PI_3NX")).toBe(true);
  });

  it("finds a giver and an organization without typing their accents (FR-76)", () => {
    const accented = makeMobileContribution({
      donorName: "José Quiñones",
      organizationName: "Église de Montréal",
    });

    for (const term of ["quinones", "Quiñones", "jose q", "eglise de mont"]) {
      expect(matchesContributionSearch(accented, term)).toBe(true);
    }

    expect(matchesContributionSearch(gift, "Adéyemi")).toBe(true);
  });

  it("finds a gift by the full gift id that Copy gift ID copies", () => {
    const noTransaction = makeMobileContribution({
      id: "8f3a2c1d-5b6e-4f70-9a8b-0c1d2e3f4a5b",
      transactionId: null,
    });

    expect(matchesContributionSearch(noTransaction, noTransaction.id)).toBe(
      true,
    );
    expect(
      matchesContributionSearch(
        noTransaction,
        ` ${noTransaction.id.toUpperCase()} `,
      ),
    ).toBe(true);
    // Hex fragments of the id must not match ordinary searches ("bead",
    // "fac", "2c1d"), so only the whole id finds the gift.
    expect(matchesContributionSearch(noTransaction, "2c1d")).toBe(false);
    expect(matchesContributionSearch(noTransaction, "8f3a2c1d")).toBe(false);
  });

  it("keeps every row for an empty query and drops rows that do not match", () => {
    expect(matchesContributionSearch(gift, "")).toBe(true);
    expect(matchesContributionSearch(gift, "   ")).toBe(true);
    expect(matchesContributionSearch(gift, undefined)).toBe(true);
    expect(matchesContributionSearch(gift, "zebra")).toBe(false);
  });

  it("never reveals an anonymous donor through search", () => {
    const anonymous = makeMobileContribution({
      donorName: "Hidden Person",
      donorEmail: "hidden@example.org",
      isAnonymous: true,
      giverWithheld: true,
    });

    expect(matchesContributionSearch(anonymous, "hidden")).toBe(false);
    expect(matchesContributionSearch(anonymous, "híddén")).toBe(false);
    expect(matchesContributionSearch(anonymous, "anonymous")).toBe(true);
  });
});

describe("donor labels", () => {
  it("shows Anonymous and withholds contact details for anonymous gifts", () => {
    const anonymous = makeMobileContribution({
      isAnonymous: true,
      giverWithheld: true,
    });

    expect(contributionDonorLabel(anonymous)).toBe("Anonymous");
    expect(contributionDonorDetail(anonymous)).toBe("Donor details hidden");
  });

  it("names the giver of an anonymous gift to a reader the server shows it to, and says the giver asked for anonymity (FR-101)", () => {
    const shown = makeMobileContribution({
      donorName: "Priya Natarajan",
      donorEmail: "priya@example.org",
      isAnonymous: true,
      giverWithheld: false,
    });

    expect(contributionDonorLabel(shown)).toBe("Priya Natarajan");
    expect(contributionDonorDetail(shown)).toBe("priya@example.org");
    expect(contributionAskedForAnonymity(shown)).toBe(true);
    expect(ASKED_TO_BE_ANONYMOUS).toBe("Asked to be anonymous");
    expect(matchesContributionSearch(shown, "natarajan")).toBe(true);
  });

  it("never says a giver asked for anonymity when the gift is not anonymous or the giver is withheld (FR-101)", () => {
    expect(contributionAskedForAnonymity(makeMobileContribution())).toBe(false);
    expect(
      contributionAskedForAnonymity(
        makeMobileContribution({ isAnonymous: true, giverWithheld: true }),
      ),
    ).toBe(false);
  });

  it("does not call a gift with no donor record Anonymous unless its giver is withheld (FR-101)", () => {
    const unlinked = makeMobileContribution({
      donorId: null,
      donorName: "Walk-in Giver",
      donorEmail: "walkin@example.org",
    });

    expect(contributionDonorLabel(unlinked)).toBe("Walk-in Giver");
    expect(matchesContributionSearch(unlinked, "anonymous")).toBe(false);
  });

  it("prefers organization, then email, then donor type", () => {
    expect(
      contributionDonorDetail(
        makeMobileContribution({ organizationName: "Peachtree Health" }),
      ),
    ).toBe("Peachtree Health");
    expect(contributionDonorDetail(makeMobileContribution())).toBe(
      "alpha@example.invalid",
    );
    expect(
      contributionDonorDetail(
        makeMobileContribution({ donorEmail: "", donorType: "Church" }),
      ),
    ).toBe("Church");
  });
});

describe("summarizeContributions", () => {
  it("totals integer cents from the shared amount by status and gift type", () => {
    const shared = makeMobileContribution().shared;

    const rows = [
      makeMobileContribution({ id: "a", status: "completed" }),
      makeMobileContribution({
        id: "b",
        status: "completed",
        type: "Recurring",
        shared: {
          ...makeMobileContribution().shared,
          amountCents: 2550,
        },
      }),
      makeMobileContribution({
        id: "c",
        status: "pending",
        shared: { ...shared, paymentStatus: "pending" },
      }),
      makeMobileContribution({
        id: "d",
        status: "processing",
        shared: { ...shared, paymentStatus: "pending" },
      }),
      makeMobileContribution({
        id: "e",
        status: "failed",
        shared: { ...shared, paymentStatus: "failed" },
      }),
    ];

    const summary = summarizeContributions(rows);

    expect(summary.totalCount).toBe(5);
    expect(summary.receivedCount).toBe(2);
    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 12_550 }]);
    expect(summary.pendingCount).toBe(2);
    expect(summary.pending).toEqual([{ currencyCode: "USD", cents: 20_000 }]);
    // Math.round(12550 / 2) = 6275 cents.
    expect(summary.average).toEqual([{ currencyCode: "USD", cents: 6275 }]);
    expect(summary.recurringCount).toBe(1);
  });

  it("counts received money net of refunds, and completed gifts as the Status filter does", () => {
    const shared = makeMobileContribution().shared;

    const rows = [
      makeMobileContribution({ id: "kept", status: "completed" }),
      // Partly refunded: still completed, but only $70.00 stayed received.
      makeMobileContribution({
        id: "partial",
        status: "completed",
        shared: {
          ...shared,
          refundState: "partial_refund",
          refundedAmountCents: 3000,
        },
      }),
      // Fully refunded: donations.status stayed "completed", but the shared
      // payment status (what the Status filter and badge use) is refunded.
      makeMobileContribution({
        id: "refunded",
        status: "completed",
        shared: {
          ...shared,
          paymentStatus: "refunded",
          refundState: "refunded",
          refundedAmountCents: 10_000,
        },
      }),
    ];

    const summary = summarizeContributions(rows);

    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 17_000 }]);
    expect(summary.receivedCount).toBe(2);
    expect(summary.refunded).toEqual([{ currencyCode: "USD", cents: 13_000 }]);
    expect(summary.refundedCount).toBe(2);
    // Math.round(17000 / 2) = 8500 cents per completed gift.
    expect(summary.average).toEqual([{ currencyCode: "USD", cents: 8500 }]);
  });

  it("counts nothing received for a gift closed by a lost dispute, while its partial refund stays refunded", () => {
    const shared = makeMobileContribution().shared;

    const rows = [
      makeMobileContribution({ id: "kept", status: "completed" }),
      makeMobileContribution({
        id: "reversed",
        status: "completed",
        shared: {
          ...shared,
          paymentStatus: "reversed",
          refundState: "partial_refund",
          refundedAmountCents: 2500,
        },
      }),
    ];

    const summary = summarizeContributions(rows);

    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 10_000 }]);
    expect(summary.receivedCount).toBe(1);
    expect(summary.refunded).toEqual([{ currencyCode: "USD", cents: 2500 }]);
    expect(summary.refundedCount).toBe(1);
  });

  it("preserves actual refunds when a correction lowers the effective gift amount", () => {
    const gift = makeMobileContribution({
      shared: {
        ...makeMobileContribution().shared,
        amountCents: 7500,
        refundedAmountCents: 8000,
        refundState: "partial_refund",
      },
    });

    const summary = summarizeContributions([gift]);

    expect(summary.refunded).toEqual([{ currencyCode: "USD", cents: 8000 }]);
    expect(summary.refundedCount).toBe(1);
    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 0 }]);
  });

  it("keeps each currency separate instead of adding euros to dollars", () => {
    const eur = makeMobileContribution({
      id: "eur",
      shared: {
        ...makeMobileContribution().shared,
        amountCents: 5000,
        currencyCode: "eur",
      },
    });

    const summary = summarizeContributions([
      makeMobileContribution({ id: "usd" }),
      eur,
    ]);

    expect(summary.received).toEqual([
      { currencyCode: "USD", cents: 10_000 },
      { currencyCode: "EUR", cents: 5000 },
    ]);
    expect(formatCurrencyAmounts(summary.received)).toBe("$100.00 + €50.00");
  });

  it("formats an empty total as zero in the fallback currency", () => {
    expect(formatCurrencyAmounts([])).toBe("$0.00");
  });

  it("does not subtract recorded refunds a second time when a posted row amount is already net of refunds", () => {
    const base = makeMobileContribution();

    const postedPartialRefund = makeMobileContribution({
      id: "posted-partial",
      status: "completed",
      amount: 6500,
      amountGross: 10_000,
      shared: {
        ...base.shared,
        amountCents: 6500,
        amountNetOfRefunds: true,
        refundState: "partial_refund",
        refundedAmountCents: 1500,
      },
    });

    const postedFullRefund = makeMobileContribution({
      id: "posted-full",
      status: "completed",
      amount: 0,
      amountGross: 10_000,
      shared: {
        ...base.shared,
        amountCents: 0,
        amountNetOfRefunds: true,
        paymentStatus: "refunded",
        refundState: "refunded",
        refundedAmountCents: 10_000,
      },
    });

    const summary = summarizeContributions([
      postedPartialRefund,
      postedFullRefund,
    ]);

    expect(summary.received).toEqual([{ currencyCode: "USD", cents: 6500 }]);
    expect(summary.receivedCount).toBe(1);
    expect(summary.average).toEqual([{ currencyCode: "USD", cents: 6500 }]);
    expect(summary.refunded).toEqual([{ currencyCode: "USD", cents: 11_500 }]);
    expect(summary.refundedCount).toBe(2);
  });
});

describe("effectiveContributionStatus", () => {
  it("shows a fully refunded gift as refunded, as the Status filter matches it", () => {
    const shared = makeMobileContribution().shared;
    expect(
      effectiveContributionStatus(
        makeMobileContribution({
          status: "completed",
          shared: { ...shared, paymentStatus: "refunded" },
        }),
      ),
    ).toBe("refunded");
    // Partial refunds stay completed; other grid statuses are unchanged.
    expect(
      effectiveContributionStatus(
        makeMobileContribution({
          status: "completed",
          shared: { ...shared, refundState: "partial_refund" },
        }),
      ),
    ).toBe("completed");
    expect(
      effectiveContributionStatus(
        makeMobileContribution({
          status: "processing",
          shared: { ...shared, paymentStatus: "pending" },
        }),
      ),
    ).toBe("processing");
  });

  it("shows a gift closed by a lost dispute as reversed", () => {
    const shared = makeMobileContribution().shared;

    expect(
      effectiveContributionStatus(
        makeMobileContribution({
          status: "completed",
          shared: { ...shared, paymentStatus: "reversed" },
        }),
      ),
    ).toBe("reversed");
    expect(
      effectiveContributionStatus(
        makeMobileContribution({
          status: "processing",
          shared: { ...shared, paymentStatus: "reversed" },
        }),
      ),
    ).toBe("reversed");
  });
});

describe("planBulkReceipt", () => {
  function postedGift(overrides: Partial<Contribution> = {}) {
    return makeMobileContribution({
      isLineBasedGift: true,
      stagedGiftStatus: "posted",
      ...overrides,
    });
  }

  it("sends only gifts the server would receipt and names why the rest are skipped", () => {
    const ready = postedGift({ id: "ready" });

    const pending = postedGift({
      id: "pending",
      status: "pending",
    });

    const processing = postedGift({
      id: "processing",
      status: "processing",
    });

    const noRecord = postedGift({
      id: "no-record",
      stagedGiftId: null,
    });

    const plan = planBulkReceipt([ready, pending, processing, noRecord]);

    expect(plan.ready.map((row) => row.id)).toEqual(["ready"]);
    expect(plan.skippedCount).toBe(3);
    expect(plan.skipped).toEqual([
      { reason: "The payment is not completed yet.", count: 2 },
      {
        reason: "No processed gift record to send a receipt from yet.",
        count: 1,
      },
    ]);
  });

  it("names why an imported gift gets no receipt", () => {
    const base = postedGift({ id: "imported", stagedGiftId: null });

    const imported = postedGift({
      id: "imported",
      stagedGiftId: null,
      stagedGiftStatus: null,
      shared: { ...base.shared, recordedOutsideAsym: true },
    });

    expect(planBulkReceipt([imported])).toMatchObject({
      ready: [],
      skipped: [
        {
          reason: "Recorded outside Asym, so Asym sends no receipt.",
          count: 1,
        },
      ],
    });
  });

  it("skips a suppressed receipt with the server's reason even though the grid shows Not sent", () => {
    const base = postedGift({ id: "suppressed" });

    const suppressed = postedGift({
      id: "suppressed",
      receiptStatus: "not_sent",
      shared: {
        ...base.shared,
        receiptStatus: "not_sent",
        receiptSuppressed: true,
      },
    });

    const notRequired = postedGift({
      id: "not-required",
      receiptStatus: "not_sent",
      shared: { ...base.shared, receiptStatus: "not_sent" },
    });

    const plan = planBulkReceipt([suppressed, notRequired]);

    expect(plan.ready.map((row) => row.id)).toEqual(["not-required"]);
    expect(plan.skipped).toEqual([
      { reason: "Receipts are suppressed for this gift.", count: 1 },
    ]);
  });

  it.each([
    ["unknown", "sent"],
    ["unknown", "failed"],
    ["queued", "pending"],
    ["sending", "sent"],
    ["not_due", "not_sent"],
  ] as const)(
    "excludes %s delivery even when the gift shows %s and staff approve copies",
    (state, receiptStatus) => {
      const blocked = postedGift({
        id: "pending-review",
        receiptStatus,
        receiptSent: receiptStatus === "sent",
        receiptState: {
          state,
          reason: state === "unknown" ? "outcome_unknown" : null,
          factsVersion: 2,
          receiptNumber: 7,
          attemptedAt: null,
          nextAttemptAt: null,
          attemptId: "11111111-1111-4111-8111-111111111119",
          ...(state === "unknown" && receiptStatus === "sent"
            ? { previouslyAccepted: true as const }
            : undefined),
        },
      });

      const first = postedGift({ id: "ready" });

      const accepted = postedGift({
        id: "confirmed",
        receiptStatus: "sent",
        receiptSent: true,
      });

      const plan = planBulkReceipt([blocked, first, accepted]);

      expect(plan.skippedCount).toBe(1);
      expect(plan.skipped[0]?.count).toBe(1);
      expect(plan.skipped[0]?.reason).toBeTruthy();
      expect(bulkReceiptRowsToSend(plan, false)).toEqual([first]);
      expect(bulkReceiptRowsToSend(plan, true)).toEqual([first, accepted]);
    },
  );

  it("keeps gifts whose receipt was already sent apart from first sends", () => {
    const fresh = postedGift({ id: "fresh" });

    const sent = postedGift({
      id: "sent",
      receiptStatus: "sent",
      receiptSent: true,
    });

    const failed = postedGift({
      id: "failed",
      receiptStatus: "failed",
    });

    const sentButPending = postedGift({
      id: "sent-pending",
      receiptStatus: "sent",
      receiptSent: true,
      status: "pending",
    });

    const plan = planBulkReceipt([fresh, sent, failed, sentButPending]);

    // A failed receipt never reached the donor, so it is a first send.
    expect(plan.ready.map((row) => row.id)).toEqual(["fresh", "failed"]);
    expect(plan.alreadySent.map((row) => row.id)).toEqual(["sent"]);
    // A server-blocked gift is skipped whatever its receipt status.
    expect(plan.skippedCount).toBe(1);
    expect(plan.skipped).toEqual([
      { reason: "The payment is not completed yet.", count: 1 },
    ]);
  });

  it("sends already-sent gifts again only when resends are included", () => {
    const fresh = postedGift({ id: "fresh" });

    const sent = postedGift({
      id: "sent",
      receiptStatus: "sent",
      receiptSent: true,
    });

    const plan = planBulkReceipt([fresh, sent]);

    expect(bulkReceiptRowsToSend(plan, false).map((row) => row.id)).toEqual([
      "fresh",
    ]);
    expect(bulkReceiptRowsToSend(plan, true).map((row) => row.id)).toEqual([
      "fresh",
      "sent",
    ]);
  });

  it("reports nothing skipped when every gift is ready", () => {
    const plan = planBulkReceipt([postedGift()]);
    expect(plan.ready).toHaveLength(1);
    expect(plan.alreadySent).toEqual([]);
    expect(plan.skipped).toEqual([]);
    expect(plan.skippedCount).toBe(0);
  });

  it("excludes older gifts from both first sends and additional copies", () => {
    const first = makeMobileContribution({
      id: "legacy",
      stagedGiftStatus: "received",
      status: "completed",
    });

    const sent = makeMobileContribution({
      ...first,
      id: "legacy-sent",
      receiptStatus: "sent",
      receiptSent: true,
    });

    const posted = makeMobileContribution({
      id: "posted",
      isLineBasedGift: true,
      stagedGiftStatus: "posted",
      status: "completed",
    });

    const plan = planBulkReceipt([first, sent, posted]);

    expect(plan.ready.map((row) => row.id)).toEqual(["posted"]);
    expect(plan.alreadySent).toEqual([]);
    expect(plan.skipped).toEqual([
      {
        reason: "Receipts cannot be sent for gifts in the older format.",
        count: 2,
      },
    ]);
    expect(bulkReceiptRowsToSend(plan, true)).toEqual([posted]);
  });

  it("A6: skips paid unposted line-based gifts and includes posted line-based gifts in bulk receipt plans", () => {
    const unposted = makeMobileContribution({
      id: "line-unposted",
      isLineBasedGift: true,
      stagedGiftStatus: "needs_review",
      status: "completed",
    });

    const posted = makeMobileContribution({
      id: "line-posted",
      isLineBasedGift: true,
      stagedGiftStatus: "posted",
      status: "completed",
    });

    const plan = planBulkReceipt([unposted, posted]);
    expect(plan.ready.map((row) => row.id)).toEqual(["line-posted"]);
    expect(plan.skippedCount).toBe(1);
    expect(plan.skipped[0]?.reason).toMatch(/approved and posted/i);
  });
});
