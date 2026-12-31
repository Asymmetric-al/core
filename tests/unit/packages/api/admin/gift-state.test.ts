import { describe, expect, it } from "vitest";

import {
  buildSharedContributionRowFields,
  matchesSharedContributionFilter,
  sharedDisputeExcessText,
  sharedDisputeLabel,
  sharedGiftDateText,
  sharedGiftMoneyBucket,
  sharedGiftStatus,
  sharedReceiptDisplay,
  sharedReviewReasonLabel,
  sharedReviewReasonSummary,
  SHARED_GIFT_STATUS_LABELS,
} from "../../../../../packages/api/src/admin/contribution-shared";
import type {
  BuildSharedContributionRowFieldsInput,
  ReceiptDeliveryState,
} from "../../../../../packages/api/src/admin/contribution-shared";
import { projectCurrentReceiptFields } from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import { sharedContributionRowFieldsSchema } from "../../../../../packages/api/src/admin/contribution-shared/row-schema";

import type { SharedContributionRowFields } from "@asym/database/types";

const STARTED = "2026-12-22T09:15:00.000Z";

interface GiftFacts {
  intakeFormat?: string | null;
  amount?: number;
  originalAmount?: number;
  payment?: string;
  giftDate?: string | null;
  refunded?: number;
  staged?: { status: string; giftDate: string | null; receipt?: string } | null;
  isPosted?: boolean;
  dispute?: BuildSharedContributionRowFieldsInput["dispute"];
}

function gift({
  intakeFormat = "line_based",
  amount = 5000,
  originalAmount = 5000,
  payment = "completed",
  giftDate = STARTED,
  refunded = 0,
  staged = null,
  isPosted = false,
  dispute,
}: GiftFacts) {
  return buildSharedContributionRowFields({
    donation: {
      id: "gift-1",
      donor_id: "donor-1",
      missionary_id: null,
      fund_id: "fund-1",
      amount,
      currency: "usd",
      status: payment,
      intake_format: intakeFormat,
      gift_date: giftDate,
      refund_amount: refunded,
      refunded_at: null,
      created_at: STARTED,
      updated_at: STARTED,
    },
    donor: { id: "donor-1", name: "Ada Giver", email: "ada@example.invalid" },
    profile: null,
    fund: { id: "fund-1", name: "General Fund" },
    missionary: null,
    refundBasis: { originalAmountCents: originalAmount },
    amountNetOfRefunds: isPosted,
    isPosted,
    dispute,
    stagedGift: staged
      ? {
          id: "staged-1",
          status: staged.status,
          receipt_status: staged.receipt ?? "pending",
          crm_post_status: null,
          gift_date: staged.giftDate,
        }
      : null,
  });
}

function delivery(state: ReceiptDeliveryState["state"]): ReceiptDeliveryState {
  return {
    state,
    factsVersion: state === "not_due" ? null : 1,
    receiptNumber: null,
    reason: null,
    attemptedAt: null,
    nextAttemptAt: null,
  };
}

const DATED = "2026-12-21";

type Expected = {
  postingState: SharedContributionRowFields["postingState"];
  status: ReturnType<typeof sharedGiftStatus>;
  money: ReturnType<typeof sharedGiftMoneyBucket>;
  pendingDate: true | undefined;
  receipt: string;
};

const STATES: [string, GiftFacts, Expected][] = [
  [
    "paid, just received, undated",
    { staged: { status: "received", giftDate: null } },
    {
      postingState: "needs_review",
      status: "needs_review",
      money: "pending",
      pendingDate: true,
      receipt: "Not yet",
    },
  ],
  [
    "paid, received, dated",
    { staged: { status: "received", giftDate: DATED } },
    {
      postingState: "needs_review",
      status: "needs_review",
      money: "pending",
      pendingDate: undefined,
      receipt: "Not yet",
    },
  ],
  [
    "paid, needs review, undated",
    { staged: { status: "needs_review", giftDate: null } },
    {
      postingState: "needs_review",
      status: "needs_review",
      money: "pending",
      pendingDate: true,
      receipt: "Not yet",
    },
  ],
  [
    "paid, needs review, dated",
    { staged: { status: "needs_review", giftDate: DATED } },
    {
      postingState: "needs_review",
      status: "needs_review",
      money: "pending",
      pendingDate: undefined,
      receipt: "Not yet",
    },
  ],
  [
    "paid, ready to post, undated",
    { staged: { status: "ready_to_post", giftDate: null } },
    {
      postingState: "ready_to_post",
      status: "ready_to_post",
      money: "pending",
      pendingDate: true,
      receipt: "Not yet",
    },
  ],
  [
    "paid, ready to post, dated",
    { staged: { status: "ready_to_post", giftDate: DATED } },
    {
      postingState: "ready_to_post",
      status: "ready_to_post",
      money: "pending",
      pendingDate: undefined,
      receipt: "Not yet",
    },
  ],
  [
    "posted and dated",
    { staged: { status: "posted", giftDate: DATED }, isPosted: true },
    {
      postingState: "posted",
      status: "completed",
      money: "received",
      pendingDate: undefined,
      receipt: "Not yet",
    },
  ],
  [
    "posted before staged gifts had a date of their own",
    { staged: { status: "posted", giftDate: null }, isPosted: true },
    {
      postingState: "posted",
      status: "completed",
      money: "received",
      pendingDate: undefined,
      receipt: "Not yet",
    },
  ],
  [
    "closed by a full refund before posting",
    { staged: { status: "refunded", giftDate: null }, refunded: 5000 },
    {
      postingState: "closed",
      status: "refunded",
      money: null,
      pendingDate: true,
      receipt: "Not due",
    },
  ],
  [
    "closed by a lost dispute before posting",
    { staged: { status: "voided", giftDate: DATED } },
    {
      postingState: "closed",
      status: "reversed",
      money: null,
      pendingDate: undefined,
      receipt: "Not due",
    },
  ],
  [
    "closed because its intake failed",
    { staged: { status: "failed", giftDate: null }, payment: "failed" },
    {
      postingState: "closed",
      status: "failed",
      money: null,
      pendingDate: true,
      receipt: "Not due",
    },
  ],
  [
    "still processing, with nothing staged",
    { payment: "processing" },
    {
      postingState: undefined,
      status: "pending",
      money: "pending",
      pendingDate: true,
      receipt: "Not yet",
    },
  ],
  [
    "failed payment, with nothing staged",
    { payment: "failed" },
    {
      postingState: undefined,
      status: "failed",
      money: null,
      pendingDate: true,
      receipt: "Not due",
    },
  ],
];

describe("one derivation of a gift's state (FR-68, FR-77)", () => {
  it.each(STATES)("%s", (_name, facts, expected) => {
    const shared = gift(facts);

    expect({
      postingState: shared.postingState,
      status: sharedGiftStatus(shared),
      money: sharedGiftMoneyBucket(shared),
      pendingDate: shared.giftDatePending,
      receipt: sharedReceiptDisplay(shared, null).label,
    }).toEqual(expected);
  });

  it.each(STATES)(
    "%s: a receipt state the server returned is shown instead of the derived word",
    (_name, facts) => {
      const shared = projectCurrentReceiptFields(
        gift(facts),
        "pending",
        delivery("held"),
      );

      expect(shared.receiptDue).toBeUndefined();
      expect(sharedReceiptDisplay(shared, delivery("held")).label).toBe(
        "Held · v1",
      );
    },
  );

  it("a receipt the server says is not due reads Not due on every screen, with or without the delivery record", () => {
    const shared = projectCurrentReceiptFields(
      gift({
        staged: { status: "posted", giftDate: DATED },
        isPosted: true,
        refunded: 5000,
        amount: 0,
      }),
      "not_sent",
      delivery("not_due"),
    );

    expect(sharedReceiptDisplay(shared, delivery("not_due")).label).toBe(
      "Not due",
    );
    expect(sharedReceiptDisplay(shared, null).label).toBe("Not due");
  });

  it("a recorded receipt keeps its own word when the reader has no delivery state", () => {
    const shared = projectCurrentReceiptFields(
      gift({
        staged: { status: "posted", giftDate: DATED, receipt: "sent" },
        isPosted: true,
      }),
      "sent",
      null,
    );

    expect(sharedReceiptDisplay(shared, null)).toEqual({
      status: "sent",
      label: "Sent",
    });
  });

  it("a gift in the older format carries no state, date or dispute of its own, and no receipt is due for it (red: Queued, though none is ever made)", () => {
    const shared = gift({
      intakeFormat: "legacy_header",
      staged: { status: "needs_review", giftDate: null },
    });

    expect(Object.keys(shared)).not.toEqual(
      expect.arrayContaining(["postingState"]),
    );
    expect(shared).not.toHaveProperty("giftDatePending");
    expect(shared).not.toHaveProperty("dispute");
    expect(sharedGiftStatus(shared)).toBe("completed");
    expect(sharedGiftMoneyBucket(shared)).toBe("received");
    expect(sharedReceiptDisplay(shared, null)).toEqual({
      status: "not_sent",
      label: "Not due",
    });
  });

  it.each([
    ["sent", "Sent"],
    ["failed", "Failed"],
    ["suppressed", "Not sent"],
  ])(
    "an older gift whose receipt is recorded as %s keeps saying %s",
    (receipt, label) => {
      const shared = gift({
        intakeFormat: "legacy_header",
        staged: { status: "posted", giftDate: DATED, receipt },
      });

      expect(shared).not.toHaveProperty("receiptDue");
      expect(sharedReceiptDisplay(shared, null).label).toBe(label);
    },
  );

  it.each([
    ["failed", "failed", "Failed · v1"],
    ["unknown", "failed", "Delivery unknown · v1"],
    ["queued", "pending", "Queued · v1"],
  ] as const)(
    "shows the %s resend after a prior acceptance",
    (state, status, label) => {
      const current = delivery(state);

      const shared = projectCurrentReceiptFields(
        gift({ staged: { status: "posted", giftDate: DATED }, isPosted: true }),
        "sent",
        current,
      );

      expect(sharedReceiptDisplay(shared, current)).toEqual({ label, status });
      expect(shared.receiptStatus).toBe("sent");
    },
  );

  it("an older gift with a delivery record shows that record", () => {
    const shared = projectCurrentReceiptFields(
      gift({ intakeFormat: "legacy_header" }),
      "pending",
      delivery("held"),
    );

    expect(sharedReceiptDisplay(shared, delivery("held")).label).toBe(
      "Held · v1",
    );
  });

  it("a gift with a posted header is posted whatever its staged row says", () => {
    const shared = gift({
      staged: { status: "ready_to_post", giftDate: null },
      isPosted: true,
    });

    expect(shared.postingState).toBe("posted");
    expect(sharedGiftMoneyBucket(shared)).toBe("received");
  });

  it("a posted gift whose money all left it, not by a refund alone, is Reversed and counts nowhere", () => {
    const lost = gift({
      staged: { status: "posted", giftDate: DATED },
      isPosted: true,
      amount: 0,
    });

    const lostAndPartlyRefunded = gift({
      staged: { status: "posted", giftDate: DATED },
      isPosted: true,
      amount: 0,
      refunded: 2000,
    });

    const refunded = gift({
      staged: { status: "posted", giftDate: DATED },
      isPosted: true,
      amount: 0,
      refunded: 5000,
    });

    expect(lost.paymentStatus).toBe("reversed");
    expect(lostAndPartlyRefunded.paymentStatus).toBe("reversed");
    expect(refunded.paymentStatus).toBe("refunded");
    expect(sharedGiftMoneyBucket(lost)).toBeNull();
    expect(sharedReceiptDisplay(lost, null).label).toBe("Not due");
  });

  it("a refund or a reversal wins over a gift that still waits for review", () => {
    const shared = gift({
      staged: { status: "needs_review", giftDate: null },
      refunded: 5000,
    });

    expect(sharedGiftStatus(shared)).toBe("refunded");
    expect(sharedGiftMoneyBucket(shared)).toBeNull();
  });
});

describe("a gift's date (FR-77)", () => {
  const print = (value: string) => `<${value}>`;

  it("a date nobody established is named as the day the gift was started", () => {
    const shared = gift({ staged: { status: "needs_review", giftDate: null } });

    expect(sharedGiftDateText(shared, print)).toEqual({
      date: "No gift date yet",
      started: `Started <${STARTED}>`,
    });
  });

  it("an established date is printed as the gift's date", () => {
    const shared = gift({
      staged: { status: "posted", giftDate: DATED },
      giftDate: DATED,
      isPosted: true,
    });

    expect(sharedGiftDateText(shared, print)).toEqual({
      date: `<${DATED}>`,
      started: null,
    });
  });

  it.each([["line_based"], [null]])(
    "a gift with no date at all (%s) never borrows its creation time or 1970",
    (intakeFormat) => {
      const shared = gift({
        intakeFormat,
        giftDate: null,
        staged: { status: "posted", giftDate: null },
        isPosted: intakeFormat === "line_based",
      });

      expect(shared.giftDate).toBe("");
      expect(shared.giftDatePending).toBe(true);
      expect(sharedGiftDateText(shared, print)).toEqual({
        date: "No gift date yet",
        started: null,
      });
    },
  );

  it("an answer from an older server, without the new fact, prints its date as today", () => {
    const { giftDatePending: _pending, ...older } = gift({
      staged: { status: "needs_review", giftDate: null },
    });

    expect(sharedGiftDateText(older, print)).toEqual({
      date: `<${STARTED}>`,
      started: null,
    });
  });
});

describe("wire compatibility of the new facts", () => {
  const full = gift({
    staged: { status: "needs_review", giftDate: null },
    dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
  });

  it("the row schema keeps every new fact (red: unknown keys are stripped)", () => {
    expect(sharedContributionRowFieldsSchema.parse(full)).toEqual(full);
    expect(full).toMatchObject({
      postingState: "needs_review",
      receiptDue: "not_yet",
      giftDatePending: true,
      dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
    });
  });

  it("an answer from an older server parses, and no enum an old page reads gained a member", () => {
    const {
      postingState: _posting,
      receiptDue: _receipt,
      giftDatePending: _date,
      dispute: _dispute,
      ...known
    } = full;

    const older: SharedContributionRowFields = known;

    expect(sharedContributionRowFieldsSchema.parse(older)).toEqual(older);
    expect(sharedGiftStatus(older)).toBe("completed");
    expect(sharedDisputeLabel(older)).toBeNull();
    expect([
      "completed",
      "pending",
      "failed",
      "refunded",
      "reversed",
    ]).toContain(full.paymentStatus);
    expect(["sent", "pending", "failed", "not_sent"]).toContain(
      full.receiptStatus,
    );
  });
});

describe("a dispute is named (FR-116)", () => {
  it("says what is held while it is open and what was lost afterwards", () => {
    expect(
      sharedDisputeLabel(
        gift({
          staged: { status: "posted", giftDate: DATED },
          isPosted: true,
          dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
        }),
      ),
    ).toBe("Dispute open · $40.00 held");
    expect(
      sharedDisputeLabel(
        gift({
          staged: { status: "posted", giftDate: DATED },
          isPosted: true,
          dispute: { state: "lost", amountCents: 4000, currencyCode: "USD" },
        }),
      ),
    ).toBe("Dispute lost · $40.00");
  });

  it.each([
    ["JPY", "¥10,300", "¥6,300", "¥4,000"],
    ["KWD", "KWD\u00A010.300", "KWD\u00A06.300", "KWD\u00A04.000"],
    [
      "ZZZ",
      "10300 ZZZ minor units",
      "6300 ZZZ minor units",
      "4000 ZZZ minor units",
    ],
  ])(
    "shows the provider's minor units for %s",
    (currencyCode, full, held, excess) => {
      const row = gift({
        staged: { status: "posted", giftDate: DATED },
        isPosted: true,
        dispute: {
          state: "open",
          currencyCode,
          amountCents: 6300,
          disputedCents: 10_300,
        },
      });

      expect(sharedDisputeLabel(row)).toBe(`Dispute open · ${held} held`);
      expect(sharedDisputeExcessText(row)).toBe(
        `${full} disputed, ${held} of it from this gift. The remaining ${excess} exceeded the gift balance when each dispute opened.`,
      );
    },
  );

  it("says what is above the gift only when something is", () => {
    const words = (dispute: SharedContributionRowFields["dispute"]) =>
      sharedDisputeExcessText(
        gift({
          staged: { status: "posted", giftDate: DATED },
          isPosted: true,
          dispute,
        }),
      );

    expect(
      words({
        state: "open",
        amountCents: 6300,
        disputedCents: 10_300,
        currencyCode: "USD",
      }),
    ).toBe(
      "$103.00 disputed, $63.00 of it from this gift. The remaining $40.00 exceeded the gift balance when each dispute opened.",
    );
    expect(
      words({
        state: "lost",
        amountCents: 0,
        disputedCents: 500,
        currencyCode: "EUR",
      }),
    ).toBe(
      "€5.00 disputed, €0.00 of it from this gift. The remaining €5.00 exceeded the gift balance when each dispute was lost.",
    );
    expect(
      words({ state: "open", amountCents: 6300, currencyCode: "USD" }),
    ).toBeNull();
    expect(words(undefined)).toBeNull();
  });

  it("an answer carries the disputed amount as it was read", () => {
    const row = gift({
      staged: { status: "posted", giftDate: DATED },
      isPosted: true,
      dispute: {
        state: "open",
        amountCents: 6300,
        disputedCents: 10_300,
        currencyCode: "USD",
      },
    });

    expect(sharedContributionRowFieldsSchema.parse(row).dispute).toEqual(
      row.dispute,
    );
  });

  it("a gift in the older format never carries a dispute", () => {
    expect(
      gift({
        intakeFormat: null,
        dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
      }),
    ).not.toHaveProperty("dispute");
  });
});

describe("review reasons read as words (FR-68)", () => {
  it.each([
    ["awaiting_review", "Waiting for a finance review"],
    ["held", "Held for a check"],
    ["donor_match_missing", "No matching donor record"],
    [
      "donor_match_missing,allocation_missing",
      "No matching donor record, No fund or missionary chosen",
    ],
    ["some_new_code", "Needs a review"],
    ["some_new_code,another_code", "Needs a review"],
  ])("%s", (reason, label) => {
    expect(sharedReviewReasonLabel(reason)).toBe(label);
    expect(sharedReviewReasonSummary(reason)).toBe(label);
  });

  it("a sentence passes through on the gift itself, never into a follow-up list", () => {
    const note = "Ask Ada Giver, then post";

    expect(sharedReviewReasonLabel(note)).toBe(note);
    expect(sharedReviewReasonSummary(note)).toBe("Needs a review");
    expect(sharedReviewReasonSummary("Refund failed after confirmation")).toBe(
      "Refund failed after confirmation",
    );
    expect(sharedReviewReasonSummary(null)).toBe("Needs a review");
    expect(sharedReviewReasonSummary("ada@example.invalid")).toBe(
      "Needs a review",
    );
  });
});

describe("the shared payment-status filter means the same on both screens", () => {
  const waiting = gift({ staged: { status: "needs_review", giftDate: null } });

  it("a paid gift that waits for review is Pending, not Completed", () => {
    expect(
      matchesSharedContributionFilter(
        { shared: waiting },
        { id: "payment_status", value: "completed" },
      ),
    ).toBe(false);
    expect(
      matchesSharedContributionFilter(
        { shared: waiting },
        { id: "payment_status", value: "pending" },
      ),
    ).toBe(true);
  });

  it("every status a gift can show has a label", () => {
    expect(SHARED_GIFT_STATUS_LABELS).toEqual({
      completed: "Completed",
      pending: "Pending",
      failed: "Failed",
      refunded: "Refunded",
      reversed: "Reversed",
      needs_review: "Needs review",
      ready_to_post: "Ready to post",
    });
  });
});
