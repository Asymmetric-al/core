import { describe, expect, it, vi } from "vitest";

import {
  getContributionReceiptSendBlock,
  receiptStatusForAction,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import {
  buildSharedContributionRowFields,
  receiptDeliveryAction,
  receiptDeliveryLabel,
  receiptDeliveryMessage,
  sharedReceiptDisplay,
} from "../../../../../packages/api/src/admin/contribution-shared";
import {
  loadStaffReceiptDeliveryStates,
  receiptDeliveryStateForViewer,
} from "../../../../../packages/api/src/admin/contribution-shared/receipt-delivery-state";
import { projectCurrentReceiptFields } from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import { sharedContributionRowFieldsSchema } from "../../../../../packages/api/src/admin/contribution-shared/row-schema";

const GIFT = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a01";

interface AnswerFields {
  state?: "withheld" | "failed";
  receipt_status?: string;
  reason?: string;
  facts_version?: number | null;
}

async function answer(row: AnswerFields) {
  const rpc = vi.fn().mockResolvedValue({
    data: [
      {
        contribution_id: GIFT,
        state: null,
        receipt_status: "pending",
        facts_version: null,
        receipt_number: null,
        reason: null,
        attempted_at: null,
        next_attempt_at: null,
        ...row,
      },
    ],
    error: null,
  });

  const answers = await loadStaffReceiptDeliveryStates({ rpc }, [GIFT]);
  const loaded = answers.get(GIFT);

  if (!loaded) {
    throw new Error("The gift has no answer.");
  }

  return loaded;
}

function giftRow(intakeFormat: string, staged: string, isPosted = false) {
  return buildSharedContributionRowFields({
    donation: {
      id: GIFT,
      donor_id: null,
      missionary_id: null,
      fund_id: null,
      amount: 5000,
      currency: "usd",
      status: "completed",
      intake_format: intakeFormat,
      gift_date: "2026-12-21",
      refund_amount: 0,
      refunded_at: null,
      created_at: null,
      updated_at: null,
    },
    donor: null,
    profile: null,
    fund: null,
    missionary: null,
    isPosted,
    stagedGift: {
      id: "staged-1",
      status: staged,
      crm_post_status: null,
      gift_date: "2026-12-21",
    },
  });
}

describe("the state of a receipt comes from its facts and delivery rows", () => {
  it.each(["no_receipt_facts", "no_delivery_record"])(
    "%s reads Unavailable, never sent and never not due",
    async (reason) => {
      const { receiptStatus, delivery } = await answer({
        reason,
        facts_version: reason === "no_delivery_record" ? 1 : null,
      });

      expect(receiptStatus).toBe("unavailable");
      expect(delivery).toMatchObject({ state: "unavailable", reason });

      if (!delivery) {
        throw new Error("The answer has no state.");
      }

      expect(receiptDeliveryLabel(delivery)).toBe("Unavailable");
      expect(receiptDeliveryMessage(delivery)).toMatch(/can’t be shown/);

      const shared = projectCurrentReceiptFields(
        giftRow("line_based", "posted", true),
        receiptStatus,
        delivery,
      );

      expect(shared).not.toHaveProperty("receiptDue");
      expect(sharedReceiptDisplay(shared, delivery)).toEqual({
        status: "unavailable",
        label: "Unavailable",
      });
      expect(sharedContributionRowFieldsSchema.parse(shared)).toEqual(shared);
    },
  );

  it("a viewer who may not see the receipt still reads why its state is missing", async () => {
    const { delivery } = await answer({ reason: "no_receipt_facts" });

    expect(receiptDeliveryStateForViewer(delivery, false)).toMatchObject({
      state: "unavailable",
      reason: "no_receipt_facts",
    });
  });

  it.each(["sent", "failed", "not_sent", "pending"])(
    "an answer without a state and a reason never passes on the coarse word %s",
    async (stored) => {
      const current = await answer({ receipt_status: stored });

      expect(current).toEqual({ receiptStatus: "pending", delivery: null });

      const posted = projectCurrentReceiptFields(
        giftRow("line_based", "posted", true),
        current.receiptStatus,
        current.delivery,
      );

      expect(posted.receiptStatus).toBe("unavailable");

      const waiting = projectCurrentReceiptFields(
        giftRow("line_based", "needs_review"),
        current.receiptStatus,
        current.delivery,
      );

      expect(waiting).toMatchObject({
        receiptStatus: "pending",
        receiptDue: "not_yet",
      });
    },
  );

  it("names the recorded reason of a posted gift that gets no receipt, and offers no send", async () => {
    const { delivery } = await answer({
      state: "withheld",
      receipt_status: "not_sent",
      reason: "issuer_tax_id_missing",
    });

    if (!delivery) {
      throw new Error("The answer has no state.");
    }

    expect(receiptDeliveryMessage(delivery)).toContain("tax ID");
    expect(receiptDeliveryAction(delivery).blocked).toBe(true);
  });

  it("offers no send without a receipt record, and warns before a first recorded send", async () => {
    const without = await answer({ reason: "no_receipt_facts" });

    const unsent = await answer({
      reason: "no_delivery_record",
      facts_version: 1,
    });

    if (!without.delivery || !unsent.delivery) {
      throw new Error("The answer has no state.");
    }

    expect(receiptDeliveryAction(without.delivery)).toMatchObject({
      label: "Send receipt",
      blocked: true,
    });

    const first = receiptDeliveryAction(unsent.delivery);

    expect(first).toMatchObject({ label: "Send receipt v1", blocked: false });
    expect(first?.description).toMatch(/may already have/);
  });

  it("the server's send rule refuses a gift without a receipt record and names the older format first", async () => {
    const { delivery, receiptStatus } = await answer({
      reason: "no_receipt_facts",
    });

    const shared = projectCurrentReceiptFields(
      giftRow("line_based", "posted", true),
      receiptStatus,
      delivery,
    );

    const status = receiptStatusForAction(shared, delivery);

    expect(status).toBe("no_receipt_record");
    expect(
      getContributionReceiptSendBlock({
        receiptStatus: status,
        paymentStatus: "completed",
        isLineBasedGift: true,
        stagedGiftStatus: "posted",
      })?.blockedReason,
    ).toBe("The receipt record for this gift is unavailable.");
    expect(
      getContributionReceiptSendBlock({
        receiptStatus: status,
        paymentStatus: "completed",
      })?.blockedReason,
    ).toBe("Receipts cannot be sent for gifts in the older format.");
  });

  it.each([
    ["render_failed", "its PDF could not be made"],
    ["template_unknown", "its PDF has no known template"],
  ])(
    "a mail that waits for a PDF which failed for good (%s) says so and asks for no second request",
    async (reason, words) => {
      const waiting = await answer({
        state: "failed",
        receipt_status: "failed",
        reason,
        facts_version: 2,
      });

      if (!waiting.delivery) {
        throw new Error("The answer has no state.");
      }

      expect(receiptDeliveryLabel(waiting.delivery)).toBe("Failed · v2");
      expect(receiptDeliveryMessage(waiting.delivery)).toBe(
        `Receipt version 2 can’t be emailed because ${words}. The donor has not been sent this version.`,
      );
      expect(receiptDeliveryAction(waiting.delivery)).toMatchObject({
        label: "Send receipt",
        blocked: true,
      });

      const copy = await answer({
        state: "failed",
        receipt_status: "sent",
        reason,
        facts_version: 1,
      });

      if (!copy.delivery) {
        throw new Error("The answer has no state.");
      }

      expect(copy.receiptStatus).toBe("sent");
      expect(receiptDeliveryMessage(copy.delivery)).toBe(
        `Receipt version 1 was accepted by the email provider. Another copy can’t be emailed because ${words}.`,
      );
      expect(receiptDeliveryAction(copy.delivery)).toMatchObject({
        label: "Resend receipt",
        blocked: true,
      });
    },
  );
});
