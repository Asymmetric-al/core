import { describe, expect, it } from "vitest";

import {
  OPERATION_CATEGORY_LABELS,
  OPERATION_DEFINITIONS,
  contributionActionName,
  contributionActionTitle,
  getContributionReceiptSendBlock,
  giftTakesCorrectedReceipt,
  isCompletedContributionPaymentStatus,
  operationDefinitionFor,
  parseAmountToCents,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { CONTRIBUTION_ACTION_TYPES } from "../../../../../packages/api/src/admin/contribution-operations/types";
import type { ContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/types";

const EMPTY_VALUES = {
  reason: "",
  confirmed: false,
} as const;

describe("OPERATION_DEFINITIONS", () => {
  it("keeps the staff amount-correction copy and cents payload", () => {
    const definition = OPERATION_DEFINITIONS.amount_correction;

    expect(definition.title).toBe("Correct gift amount");
    expect(definition.description).toBe(
      "Records an adjustment with the corrected amount. The original donation history is preserved.",
    );
    expect(definition.category).toBe("correction");
    expect(definition.riskCopy).toBe(
      "This changes the gift's effective amount everywhere it appears, including receipts and reports. High-risk corrections may require approval.",
    );
    expect(definition.downstreamEffects).toEqual([
      "Effective amount changes in CRM, the Contributions Hub, and reports.",
      "A sent receipt becomes receipt-affected and may need an updated receipt.",
    ]);
    expect(definition.requiresReason).toBe(true);
    expect(definition.requiresConfirmation).toBe(true);
    expect(definition.fields).toEqual(["amount"]);
    expect(definition.receiptFields).toEqual(["amount"]);
    expect(
      definition.buildPayload({
        values: { ...EMPTY_VALUES, amountDollars: "10.00" },
        stagedGiftId: null,
      }),
    ).toEqual({ amount: 1000 });
  });

  it("keeps the staff fund-correction copy and nulls an empty fund id", () => {
    const definition = OPERATION_DEFINITIONS.fund_correction;

    expect(definition.title).toBe("Correct fund designation");
    expect(definition.description).toBe(
      "Moves this gift's designation to a different fund through an audited adjustment.",
    );
    expect(definition.fields).toEqual(["fundId"]);
    expect(definition.receiptFields).toEqual(["designation"]);
    expect(
      definition.buildPayload({
        values: { ...EMPTY_VALUES, fundId: "fund_9" },
        stagedGiftId: "staged_1",
      }),
    ).toEqual({ fundId: "fund_9" });
    expect(
      definition.buildPayload({
        values: { ...EMPTY_VALUES, fundId: "" },
        stagedGiftId: null,
      }),
    ).toEqual({ fundId: null });
  });

  it("keeps send-receipt copy and an empty payload", () => {
    const definition = OPERATION_DEFINITIONS.resend_receipt;

    expect(definition.title).toBe("Send receipt");
    expect(definition.description).toBe(
      "Sends the gift receipt to the donor again.",
    );
    expect(definition.category).toBe("receipt");
    expect(definition.riskCopy).toBeNull();
    expect(definition.downstreamEffects).toEqual([
      "The donor receives a receipt email.",
    ]);
    expect(definition.requiresReason).toBe(false);
    expect(definition.requiresConfirmation).toBe(false);
    expect(definition.fields).toEqual([]);
    expect(definition.receiptFields).toEqual([]);
    expect(
      definition.buildPayload({
        values: { ...EMPTY_VALUES },
        stagedGiftId: null,
      }),
    ).toEqual({});
  });

  it("keeps refund copy and converts dollars to cents", () => {
    const definition = OPERATION_DEFINITIONS.refund;

    expect(definition.title).toBe("Refund gift");
    expect(definition.description).toBe(
      "Refunds the donor through the payment provider. Refunds follow tenant approval policy.",
    );
    expect(definition.category).toBe("refund");
    expect(definition.receiptFields).toEqual([]);
    expect(
      definition.buildPayload({
        values: { ...EMPTY_VALUES, amountDollars: "25.50" },
        stagedGiftId: null,
      }),
    ).toEqual({ amount: 2550 });
  });

  it("keeps approval copy for approve_staged_gift", () => {
    expect(OPERATION_DEFINITIONS.approve_staged_gift.title).toBe(
      "Approve and post gift",
    );
    expect(OPERATION_DEFINITIONS.approve_staged_gift.description).toBe(
      "Approves this gift and posts it to the contribution ledger.",
    );
    expect(
      OPERATION_DEFINITIONS.approve_staged_gift.buildPayload({
        values: { ...EMPTY_VALUES },
        stagedGiftId: "staged_1",
      }),
    ).toEqual({});
  });

  it("links an unlinked gift to the donor staff chose, with a reason and confirmation", () => {
    const definition = OPERATION_DEFINITIONS.donor_relink;

    expect(definition.actionType).toBe("donor_relink");
    expect(definition.title).toBe("Link donor");
    expect(definition.category).toBe("correction");
    expect(definition.requiresReason).toBe(true);
    expect(definition.requiresConfirmation).toBe(true);
    expect(definition.fields).toEqual(["donor"]);
    expect(definition.receiptFields).toEqual([]);
    expect(
      definition.buildPayload({
        values: {
          ...EMPTY_VALUES,
          donor: {
            id: "donor_7",
            displayName: "Ruth Ames",
            contactLine: "ruth@example.org",
          },
        },
        stagedGiftId: "staged_1",
      }),
    ).toEqual({ donorId: "donor_7" });
  });

  it("returns the same definition object from operationDefinitionFor", () => {
    expect(operationDefinitionFor("refund")).toBe(OPERATION_DEFINITIONS.refund);
  });
});

describe("OPERATION_CATEGORY_LABELS", () => {
  it("keeps the staff category labels", () => {
    expect(OPERATION_CATEGORY_LABELS).toEqual({
      correction: "Correction",
      receipt: "Receipt",
      refund: "Refund",
    });
  });
});

describe("contributionActionTitle", () => {
  it("covers every Contribution action type with known-good titles", () => {
    const expectedTitles: Record<ContributionActionType, string> = {
      resend_receipt: "Send receipt",
      approve_staged_gift: "Approve and post gift",
      refund: "Refund gift",
      donor_relink: "Link donor",
      amount_correction: "Correct gift amount",
      designation_correction: "Correct designation",
      fund_correction: "Correct fund designation",
      allocation_correction: "Correct allocation",
      receipt_correction: "Correct receipt",
      statement_correction: "Correct statement",
      payment_state_correction: "Correct payment state",
    };

    expect(CONTRIBUTION_ACTION_TYPES).toHaveLength(11);

    for (const actionType of CONTRIBUTION_ACTION_TYPES) {
      expect(contributionActionTitle(actionType)).toBe(
        expectedTitles[actionType],
      );
    }
  });
});

describe("contributionActionName", () => {
  it("names gift approval as approval and posting", () => {
    expect(contributionActionName("approve_staged_gift")).toBe(
      "Gift approval and posting",
    );
  });
});

describe("parseAmountToCents", () => {
  it("reads what staff type as exact integer cents", () => {
    expect(parseAmountToCents("10")).toBe(1000);
    expect(parseAmountToCents("10.5")).toBe(1050);
    expect(parseAmountToCents("25.50")).toBe(2550);
    expect(parseAmountToCents(" 1500.00 ")).toBe(150_000);
    // Grouped thousands are normal typing for money.
    expect(parseAmountToCents("1,500.00")).toBe(150_000);
    expect(parseAmountToCents("1,000")).toBe(100_000);
    expect(parseAmountToCents("12,345,678.90")).toBe(1_234_567_890);
    expect(parseAmountToCents("$1,500")).toBe(150_000);
    expect(parseAmountToCents(".75")).toBe(75);
    // No floating-point drift: 0.29 * 100 is 28.999… as a float.
    expect(parseAmountToCents("0.29")).toBe(29);
    expect(parseAmountToCents("1.10")).toBe(110);
  });

  it("rejects anything that is not one whole amount, rather than reading part of it", () => {
    for (const text of [
      undefined,
      "",
      "   ",
      "600abc",
      "abc",
      "1,00",
      "1,0000",
      "10,00.00",
      "0.005",
      "1.234",
      "-5",
      "+5",
      "1e3",
      "1 000",
      "1.2.3",
      "$",
      "Infinity",
      "NaN",
    ]) {
      expect(parseAmountToCents(text), String(text)).toBeNull();
    }
  });

  it("builds correction and refund payloads only from a strict amount", () => {
    expect(
      OPERATION_DEFINITIONS.amount_correction.buildPayload({
        values: { ...EMPTY_VALUES, amountDollars: "1,500.00" },
        stagedGiftId: null,
      }),
    ).toEqual({ amount: 150_000 });
    expect(() =>
      OPERATION_DEFINITIONS.amount_correction.buildPayload({
        values: { ...EMPTY_VALUES, amountDollars: "600abc" },
        stagedGiftId: null,
      }),
    ).toThrow(/amount/i);
  });
});

describe("isCompletedContributionPaymentStatus", () => {
  it.each([
    [" completed ", true],
    ["Completed", true],
    [" SUCCEEDED", true],
    ["success\t", true],
    ["completed", true],
    ["processing", false],
    [" pending ", false],
    ["refunded ", false],
    ["failed", false],
    ["", false],
    [null, false],
  ] as const)("reads %j as settled: %s", (status, settled) => {
    expect(isCompletedContributionPaymentStatus(status)).toBe(settled);
  });

  it("a gift rebuilt for a keyed retry, its imported payment reading ' completed ', takes the corrected receipt as the first call's gift does", () => {
    expect(
      giftTakesCorrectedReceipt({
        stagedGift: { status: "received" },
        shared: { receiptStatus: "pending", paymentStatus: " completed " },
      }),
    ).toBe(true);
  });
});

describe("getContributionReceiptSendBlock", () => {
  it.each(["refunded", "voided"])(
    "answers the closed-gift reason for a line-based gift closed as %s",
    (stagedGiftStatus) => {
      expect(
        getContributionReceiptSendBlock({
          receiptStatus: "pending",
          paymentStatus: "completed",
          isLineBasedGift: true,
          stagedGiftStatus,
        }),
      ).toEqual({
        blockedReason:
          "This gift is closed: its whole amount went back before posting.",
        nextStep:
          "No action is left on it. Its history and holds stay as a record.",
      });
    },
  );

  it("keeps the approve-and-post answer for a line-based gift still in review", () => {
    expect(
      getContributionReceiptSendBlock({
        receiptStatus: "pending",
        paymentStatus: "completed",
        isLineBasedGift: true,
        stagedGiftStatus: "needs_review",
      })?.nextStep,
    ).toBe("Approve and post this gift before sending a receipt.");
  });

  it("keeps a legacy gift's answer when its staged status is refunded", () => {
    expect(
      getContributionReceiptSendBlock({
        receiptStatus: "pending",
        paymentStatus: "refunded",
        stagedGiftStatus: "refunded",
      })?.blockedReason,
    ).toBe("The payment is not completed yet.");
  });
});
