import { isReceiptRecordMissing } from "../contribution-shared/receipt-delivery-state";
import type { ReceiptDeliveryState } from "../contribution-shared/receipt-delivery-state";
import {
  isSharedReceiptSuppressed,
  normalizeSharedPaymentStatus,
} from "../contribution-shared/row-contract";
import type { SharedContributionRowFields } from "../contribution-shared/row-contract";

import type { ContributionActionType } from "./types";

export type OperationCategory = "correction" | "receipt" | "refund";

export interface OperationDonorChoice {
  id: string;
  displayName: string;
  contactLine: string | null;
}

export interface OperationFieldValues {
  amountDollars?: string;
  fundId?: string;
  donor?: OperationDonorChoice | null;
  reason: string;
  confirmed: boolean;
}

export type SupportedOperationActionType = Extract<
  ContributionActionType,
  | "amount_correction"
  | "fund_correction"
  | "resend_receipt"
  | "refund"
  | "approve_staged_gift"
  | "donor_relink"
>;

export interface OperationDefinition {
  actionType: SupportedOperationActionType;
  title: string;
  description: string;
  category: OperationCategory;
  /** Risky-operation framing shown above the form (ADR-CD-033). */
  riskCopy: string | null;
  downstreamEffects: string[];
  requiresReason: boolean;
  requiresConfirmation: boolean;
  /** Which operation-specific inputs to render. */
  fields: ("amount" | "fundId" | "donor")[];
  /**
   * Receipt-visible fields this operation changes (AL-263). When non-empty
   * and the gift's receipt was already sent, the shell renders the updated
   * receipt delivery choice.
   */
  receiptFields: string[];
  buildPayload: (input: {
    values: OperationFieldValues;
    stagedGiftId: string | null;
  }) => { amount?: number; fundId?: string | null; donorId?: string | null };
}

/**
 * One whole money amount as staff type it: optional "$", digits with
 * optional grouped thousands ("1,500"), and up to two decimal places.
 */
const AMOUNT_PATTERN = /^\$?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{1,2}))?$/;

/**
 * The amount as exact integer cents, or null when the text is not one
 * whole amount. Strict on purpose: `parseFloat` read "1,500.00" as 1 and
 * "600abc" as 600, so a refund or correction could submit a different
 * amount than the one typed. The cents come from the digits (no floating
 * point), so "0.29" is 29, not 28.
 */
export function parseAmountToCents(text: string | undefined): number | null {
  const match = AMOUNT_PATTERN.exec((text ?? "").trim());

  if (!match) {
    return null;
  }

  const [, whole = "", fraction] = match;

  if (whole === "" && fraction === undefined) {
    return null;
  }

  const cents =
    Number(whole.replaceAll(",", "") || "0") * 100 +
    Number((fraction ?? "").padEnd(2, "0") || "0");

  return Number.isSafeInteger(cents) ? cents : null;
}

function dollarsToCents(amountDollars: string | undefined): number {
  const cents = parseAmountToCents(amountDollars);

  if (cents === null) {
    // The shell validates the amount before it builds a payload; a payload
    // is never built from text that is not one whole amount.
    throw new Error("The amount is not a valid money amount.");
  }

  return cents;
}

export const OPERATION_DEFINITIONS: Record<
  SupportedOperationActionType,
  OperationDefinition
> = {
  amount_correction: {
    actionType: "amount_correction",
    title: "Correct gift amount",
    description:
      "Records an adjustment with the corrected amount. The original donation history is preserved.",
    category: "correction",
    riskCopy:
      "This changes the gift's effective amount everywhere it appears, including receipts and reports. High-risk corrections may require approval.",
    downstreamEffects: [
      "Effective amount changes in CRM, the Contributions Hub, and reports.",
      "A sent receipt becomes receipt-affected and may need an updated receipt.",
    ],
    requiresReason: true,
    requiresConfirmation: true,
    fields: ["amount"],
    receiptFields: ["amount"],
    buildPayload: ({ values }) => ({
      amount: dollarsToCents(values.amountDollars),
    }),
  },
  fund_correction: {
    actionType: "fund_correction",
    title: "Correct fund designation",
    description:
      "Moves this gift's designation to a different fund through an audited adjustment.",
    category: "correction",
    riskCopy:
      "Changing the fund affects donor intent records, receipts, and CRM reporting. High-risk corrections may require approval.",
    downstreamEffects: [
      "Designation summary changes in CRM and the Contributions Hub.",
      "CRM records and receipts may need follow-up.",
    ],
    requiresReason: true,
    requiresConfirmation: true,
    fields: ["fundId"],
    receiptFields: ["designation"],
    buildPayload: ({ values }) => ({ fundId: values.fundId || null }),
  },
  resend_receipt: {
    actionType: "resend_receipt",
    title: "Send receipt",
    description: "Sends the gift receipt to the donor again.",
    category: "receipt",
    riskCopy: null,
    downstreamEffects: ["The donor receives a receipt email."],
    requiresReason: false,
    requiresConfirmation: false,
    fields: [],
    receiptFields: [],
    buildPayload: () => ({}),
  },
  refund: {
    actionType: "refund",
    title: "Refund gift",
    description:
      "Refunds the donor through the payment provider. Refunds follow tenant approval policy.",
    category: "refund",
    riskCopy:
      "Money moves back to the donor. This cannot be undone and may require approval before it executes.",
    downstreamEffects: [
      "Refund state changes in CRM, the Contributions Hub, and donor history.",
      "The provider charge is refunded for the entered amount.",
    ],
    requiresReason: true,
    requiresConfirmation: true,
    fields: ["amount"],
    receiptFields: [],
    buildPayload: ({ values }) => ({
      amount: dollarsToCents(values.amountDollars),
    }),
  },
  approve_staged_gift: {
    actionType: "approve_staged_gift",
    title: "Approve and post gift",
    description: "Approves this gift and posts it to the contribution ledger.",
    category: "correction",
    riskCopy: null,
    downstreamEffects: [
      "The gift is posted to the contribution ledger and counted in giving totals.",
    ],
    requiresReason: false,
    requiresConfirmation: false,
    fields: [],
    receiptFields: [],
    buildPayload: () => ({}),
  },
  donor_relink: {
    actionType: "donor_relink",
    title: "Link donor",
    description:
      "Links this unposted gift to the donor record you choose so it can be approved and posted.",
    category: "correction",
    riskCopy:
      "The gift will count toward the chosen donor's giving history and receipts. Check the donor and the gift before you submit.",
    downstreamEffects: [
      "The gift and its staged gift record are linked to the chosen donor.",
      "The gift can then be approved and posted to that donor's giving history.",
    ],
    requiresReason: true,
    requiresConfirmation: true,
    fields: ["donor"],
    receiptFields: [],
    buildPayload: ({ values }) => ({ donorId: values.donor?.id ?? null }),
  },
};

export const OPERATION_CATEGORY_LABELS: Record<OperationCategory, string> = {
  correction: "Correction",
  receipt: "Receipt",
  refund: "Refund",
};

const CONTRIBUTION_ACTION_TITLES: Record<ContributionActionType, string> = {
  resend_receipt: OPERATION_DEFINITIONS.resend_receipt.title,
  approve_staged_gift: OPERATION_DEFINITIONS.approve_staged_gift.title,
  refund: OPERATION_DEFINITIONS.refund.title,
  donor_relink: OPERATION_DEFINITIONS.donor_relink.title,
  amount_correction: OPERATION_DEFINITIONS.amount_correction.title,
  designation_correction: "Correct designation",
  fund_correction: OPERATION_DEFINITIONS.fund_correction.title,
  allocation_correction: "Correct allocation",
  receipt_correction: "Correct receipt",
  statement_correction: "Correct statement",
  payment_state_correction: "Correct payment state",
};

const CONTRIBUTION_ACTION_NAMES: Record<ContributionActionType, string> = {
  ...CONTRIBUTION_ACTION_TITLES,
  approve_staged_gift: "Gift approval and posting",
};

export function contributionActionTitle(
  actionType: ContributionActionType,
): string {
  return CONTRIBUTION_ACTION_TITLES[actionType];
}

export function contributionActionName(
  actionType: ContributionActionType,
): string {
  return CONTRIBUTION_ACTION_NAMES[actionType];
}

export function operationDefinitionFor(
  actionType: SupportedOperationActionType,
): OperationDefinition {
  return OPERATION_DEFINITIONS[actionType];
}

/** Payment states the server treats as settled for receipts and refunds. */
export function isCompletedContributionPaymentStatus(
  paymentStatus: string | null,
): boolean {
  return normalizeSharedPaymentStatus(paymentStatus) === "completed";
}

export interface ContributionReceiptSendBlock {
  blockedReason: string;
  nextStep: string;
}

export function receiptStatusForAction(
  shared: SharedContributionRowFields,
  delivery: ReceiptDeliveryState | null | undefined,
) {
  if (delivery?.state === "withheld" && delivery.factsVersion === null) {
    return "withheld";
  }

  if (
    shared.receiptStatus === "unavailable" &&
    (!delivery || isReceiptRecordMissing(delivery))
  ) {
    return "no_receipt_record";
  }

  return isSharedReceiptSuppressed(shared, delivery)
    ? "suppressed"
    : shared.receiptStatus;
}

export function firstReceiptNotGone(
  receiptStatus: string | null | undefined,
): boolean {
  return receiptStatus === "pending" || receiptStatus === "failed";
}

export function correctionReplacesReceipt(
  receiptStatus: string | null | undefined,
): boolean {
  return receiptStatus === "sent" || firstReceiptNotGone(receiptStatus);
}

export function receiptDeliveryIsResolved(status: string): boolean {
  return [
    "sent",
    "bounced",
    "complained",
    "failed",
    "suppressed",
    "not_sent",
  ].includes(status);
}

export function giftTakesCorrectedReceipt(
  gift: {
    stagedGift?: { status?: string | null } | null;
    shared: { receiptStatus?: string | null; paymentStatus?: string | null };
  },
  after: { paymentStatus?: string } = {},
): boolean {
  if (gift.shared.receiptStatus === "sent") {
    return true;
  }

  if (!gift.stagedGift || gift.stagedGift.status === "refunded") {
    return false;
  }

  return isCompletedContributionPaymentStatus(
    after.paymentStatus ?? gift.shared.paymentStatus ?? null,
  );
}

export const FIRST_RECEIPT_NOT_GONE_REASON =
  "No receipt has gone to the donor for this gift yet, so the corrected receipt replaces it: choose email or PDF.";

export const CORRECTED_RECEIPT_BOUNDARY_MESSAGE =
  "No corrected receipt is issued for legacy corrections; corrected receipts are issued only with posted corrections";

export const UNPOSTED_LINE_BASED_RECEIPT_REASON =
  "Receipts cannot be sent for a line-based gift until it is approved and posted.";

export const UNPOSTED_LINE_BASED_RECEIPT_NEXT_STEP =
  "Approve and post this gift before sending a receipt.";

export const NO_STAGED_GIFT_REASON =
  "This gift has no finance review record, so you can't approve it or send a receipt here.";

export const NO_STAGED_GIFT_NEXT_STEP =
  "The gift record is valid and read-only. Check its payment status. Don't enter the gift again.";

export const CLOSED_RETURNED_GIFT_REASON =
  "This gift is closed: its whole amount went back before posting.";

export const CLOSED_RETURNED_GIFT_NEXT_STEP =
  "No action is left on it. Its history and holds stay as a record.";

export function isClosedReturnedLineBasedGift(input: {
  isLineBasedGift?: boolean;
  stagedGiftStatus?: string | null;
}): boolean {
  return (
    input.isLineBasedGift === true &&
    (input.stagedGiftStatus === "refunded" ||
      input.stagedGiftStatus === "voided")
  );
}

/**
 * Why a receipt cannot be sent for a gift that has a staged gift record, or
 * null when it can. The server's `resend_receipt` availability applies this
 * rule, and it lives here (a client-safe module) so the Hub's bulk receipt
 * dialog counts exactly the gifts the server would receipt.
 */
export function getContributionReceiptSendBlock(input: {
  receiptStatus: string | null;
  paymentStatus: string | null;
  isLineBasedGift?: boolean;
  stagedGiftStatus?: string | null;
}): ContributionReceiptSendBlock | null {
  if (isClosedReturnedLineBasedGift(input)) {
    return {
      blockedReason: CLOSED_RETURNED_GIFT_REASON,
      nextStep: CLOSED_RETURNED_GIFT_NEXT_STEP,
    };
  }

  if (input.isLineBasedGift === true && input.stagedGiftStatus !== "posted") {
    return {
      blockedReason: UNPOSTED_LINE_BASED_RECEIPT_REASON,
      nextStep: UNPOSTED_LINE_BASED_RECEIPT_NEXT_STEP,
    };
  }

  if (input.receiptStatus === "withheld") {
    return {
      blockedReason: "This receipt is withheld.",
      nextStep: "Ask a receipt manager to review the gift.",
    };
  }

  if (input.receiptStatus === "suppressed") {
    return {
      blockedReason: "Receipts are suppressed for this gift.",
      nextStep:
        "Review the donor's receipt preference before sending donor communication.",
    };
  }

  if (!isCompletedContributionPaymentStatus(input.paymentStatus)) {
    return {
      blockedReason: "The payment is not completed yet.",
      nextStep: "Receipts can be sent once the gift payment completes.",
    };
  }

  if (input.isLineBasedGift !== true) {
    return {
      blockedReason: "Receipts cannot be sent for gifts in the older format.",
      nextStep: "Check the gift's receipt history before contacting the donor.",
    };
  }

  if (input.receiptStatus === "no_receipt_record") {
    return {
      blockedReason: "The receipt record for this gift is unavailable.",
      nextStep: "Ask a receipt manager to review the gift.",
    };
  }

  return null;
}

export const RETURNED_GIFT_REFUSAL =
  "Pre-posted reversals exhaust gift balance.";

export const RETURNED_GIFT_MESSAGE =
  "This gift's money has all gone back, so it cannot be posted. It is closed and stays out of the totals.";

export const RETURNED_GIFT_UNCLOSED_MESSAGE =
  "This gift's money has all gone back, so it cannot be posted. It could not be closed just now. Try again.";

export interface PostingCommandRefusalDescriptor {
  status: number;
  message: string;
  stale: boolean;
}

export const POSTING_COMMAND_REFUSAL_MAP = {
  staged_gift_stale_revision: {
    status: 409,
    message:
      "Another person changed this gift since you loaded it. Reload the latest detail, review the changes, and try again.",
    stale: true,
  },
  staged_gift_already_posted: {
    status: 409,
    message:
      "This gift is already posted. It changed since you loaded it, so refresh the detail to see the posted gift.",
    stale: true,
  },
  staged_gift_not_relinkable: {
    status: 409,
    message:
      "This gift can no longer be relinked in its current state. Reload the latest detail to review its status.",
    stale: true,
  },
  staged_gift_refunded_or_closed: {
    status: 409,
    message:
      "This gift cannot be posted: it has failed, been voided or refunded, or a refund on it is still open. Reload the latest detail to review its status.",
    stale: true,
  },
  [RETURNED_GIFT_REFUSAL]: {
    status: 409,
    message: RETURNED_GIFT_UNCLOSED_MESSAGE,
    stale: true,
  },
  staged_gift_held: {
    status: 409,
    message:
      "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.",
    stale: false,
  },
  staged_gift_donor_required: {
    status: 409,
    message:
      "This gift needs a linked donor before it can be posted. Link a donor first, then approve and post.",
    stale: false,
  },
  staged_gift_unpaid: {
    status: 409,
    message:
      "This gift is not paid yet, so it cannot be posted. Wait for payment to settle before approving.",
    stale: false,
  },
  staged_gift_refund_reserved: {
    status: 409,
    message:
      "A refund has been reserved or is in progress for this gift, so it cannot be approved or posted. It remains received and not counted.",
    stale: false,
  },
  staged_gift_deferred_event: {
    status: 409,
    message:
      "A reversing payment event or open payment task is still pending on this gift. Resolve it before approving and posting.",
    stale: false,
  },
  staged_gift_allocations_unbalanced: {
    status: 409,
    message:
      "The gift's line amounts do not add up to the payment amount. Correct the line breakdown before approving and posting.",
    stale: false,
  },
  staged_gift_issuer_tax_time_zone_missing: {
    status: 409,
    message:
      "This gift's date cannot be set yet because its legal entity has no tax time zone. Set the tax time zone in Payments settings, then approve and post.",
    stale: false,
  },
  staged_gift_payment_time_unknown: {
    status: 409,
    message:
      "This gift's date cannot be set because no payment record says when it was paid. Check the payment with the payment provider before posting.",
    stale: false,
  },
  legacy_staged_gift_refused: {
    status: 409,
    message:
      "This gift uses the older intake format and cannot be updated with line-based posting commands. Use the legacy contribution controls instead.",
    stale: false,
  },
  approve_idempotency_key_conflict: {
    status: 409,
    message:
      "That approval request key was already used for a different gift. Reload the gift detail and submit a fresh approval.",
    stale: false,
  },
  read_committed_required: {
    status: 409,
    message:
      "This action could not run because the database transaction used an unsupported isolation level. Try again.",
    stale: false,
  },
  staged_gift_not_found: {
    status: 404,
    message:
      "This staged gift could not be found in your organization. Reload the list and try again.",
    stale: false,
  },
  donor_not_found: {
    status: 404,
    message:
      "The selected donor could not be found in your organization. Choose another donor and try again.",
    stale: false,
  },
  donor_archived: {
    status: 409,
    message: "That donor is archived. Choose another donor.",
    stale: false,
  },
  legal_entity_not_found: {
    status: 404,
    message:
      "This organization does not have an active legal entity configured for posting. Configure a legal entity in settings before posting.",
    stale: false,
  },
  staged_gift_approve_reason_invalid: {
    status: 400,
    message:
      "Enter an approval note between 3 and 500 characters before posting.",
    stale: false,
  },
  staged_gift_relink_reason_invalid: {
    status: 400,
    message:
      "Enter a relink reason between 3 and 500 characters before saving.",
    stale: false,
  },
  staged_gift_approve_input_invalid: {
    status: 400,
    message:
      "Required approval details are missing. Reload the gift detail and try again.",
    stale: false,
  },
  staged_gift_relink_input_invalid: {
    status: 400,
    message:
      "Required donor relink details are missing. Reload the gift detail and try again.",
    stale: false,
  },
} as const satisfies Record<string, PostingCommandRefusalDescriptor>;

function isPostingRefusal(
  key: string,
): key is keyof typeof POSTING_COMMAND_REFUSAL_MAP {
  return Object.hasOwn(POSTING_COMMAND_REFUSAL_MAP, key);
}

const POSTING_AUTHORITY_REFUSAL_MESSAGE =
  "You no longer have permission to run this action for this organization. Refresh the page or ask an administrator to check your access.";

export function describePostingCommandRefusal(
  error: { code?: string; message: string },
  fallback: string,
): PostingCommandRefusalDescriptor {
  const key = error.message.trim();

  if (isPostingRefusal(key)) {
    return POSTING_COMMAND_REFUSAL_MAP[key];
  }

  if (error.code === "42501" || key.startsWith("tenant_guard:")) {
    return {
      status: 403,
      message: POSTING_AUTHORITY_REFUSAL_MESSAGE,
      stale: false,
    };
  }

  if (error.code === "P0002") {
    return {
      status: 404,
      message:
        "The requested gift or linked record could not be found. Reload the page and try again.",
      stale: false,
    };
  }

  if (
    error.code === "22023" ||
    error.code === "22P02" ||
    error.code === "22007" ||
    error.code === "22008" ||
    error.code === "22004"
  ) {
    return {
      status: 400,
      message:
        "The submitted gift details are not valid. Reload the gift detail and try again.",
      stale: false,
    };
  }

  if (
    error.code === "40001" ||
    error.code === "23505" ||
    error.code === "23514" ||
    error.code === "55000"
  ) {
    return {
      status: 409,
      message:
        "This gift could not be updated in its current state. Reload the latest detail and try again.",
      stale: error.code === "40001",
    };
  }

  return {
    status: 500,
    message: fallback,
    stale: false,
  };
}

const STALE_POSTING_REFUSAL_MESSAGES: ReadonlySet<string> = new Set([
  RETURNED_GIFT_MESSAGE,
  ...Object.values(POSTING_COMMAND_REFUSAL_MAP)
    .filter((entry) => entry.stale)
    .map((entry) => entry.message),
]);

export function isStaleContributionErrorMessage(message: string): boolean {
  return (
    /changed since you loaded/i.test(message) ||
    /another person changed this gift/i.test(message) ||
    /another person already posted this gift/i.test(message) ||
    /can no longer be relinked/i.test(message) ||
    /already been refunded, voided, or closed/i.test(message) ||
    STALE_POSTING_REFUSAL_MESSAGES.has(message)
  );
}

const RECEIPT_RESEND_INVALID_MESSAGE =
  "The resend request is not valid. Reload the gift and try again.";

const RECEIPT_RESEND_REFUSAL_MAP = {
  unposted_line_based_receipt: {
    status: 409,
    message: UNPOSTED_LINE_BASED_RECEIPT_REASON,
    stale: false,
  },
  receipt_delivery_bounced: {
    status: 409,
    message:
      "This receipt bounced or was reported as spam, so nothing was queued. Check the email send log for this gift.",
    stale: false,
  },
  receipt_delivery_not_found: {
    status: 404,
    message: "Receipt delivery not found. Reload the gift and try again.",
    stale: false,
  },
  corrected_receipt_file_unavailable: {
    status: 409,
    message:
      "The correction was applied. Its corrected receipt is waiting for a PDF linked to this correction, so nothing was queued.",
    stale: false,
  },
  receipt_delivery_cycle: {
    status: 409,
    message:
      "This gift's receipt history cannot be followed, so nothing was queued. Check the email send log for this gift.",
    stale: false,
  },
  receipt_resend_key_reused: {
    status: 409,
    message:
      "That request was already used for a different receipt. Reload the gift and send again.",
    stale: false,
  },
  contribution_not_found: {
    status: 404,
    message:
      "This gift could not be found in your organization. Reload the list and try again.",
    stale: false,
  },
  receipt_resend_input_invalid: {
    status: 400,
    message: RECEIPT_RESEND_INVALID_MESSAGE,
    stale: false,
  },
  receipt_resend_request_key_invalid: {
    status: 400,
    message: RECEIPT_RESEND_INVALID_MESSAGE,
    stale: false,
  },
  receipt_resend_source_surface_invalid: {
    status: 400,
    message: RECEIPT_RESEND_INVALID_MESSAGE,
    stale: false,
  },
  receipt_resend_evidence_invalid: {
    status: 400,
    message:
      "The provider evidence does not establish non-delivery for this receipt.",
    stale: false,
  },
  receipt_resend_evidence_requires_parent: {
    status: 400,
    message:
      "The provider evidence does not establish non-delivery for this receipt.",
    stale: false,
  },
} as const satisfies Record<string, PostingCommandRefusalDescriptor>;

const RECEIPT_RESEND_SENTENCES: ReadonlySet<string> = new Set([
  "Delivery is unresolved. Review the provider outcome before sending another receipt.",
  "Reload and review the current receipt delivery before sending another copy.",
  "The reviewed delivery does not belong to the current receipt.",
  "A linked resend already exists. Reload the gift to review its delivery.",
  "This delivery is no longer unknown. Reload the gift.",
]);

const RECEIPT_RESEND_CODE_REFUSALS = {
  "40001": {
    status: 409,
    message:
      "The delivery changed. Reload the gift and review its current delivery.",
    stale: true,
  },
  "42501": {
    status: 403,
    message: "Your active assignment cannot authorize this receipt resend.",
    stale: false,
  },
  P0002: {
    status: 404,
    message:
      "No unknown receipt delivery matches this gift and provider identifier.",
    stale: false,
  },
  "22023": {
    status: 400,
    message:
      "The provider evidence does not establish non-delivery for this receipt.",
    stale: false,
  },
} as const satisfies Record<string, PostingCommandRefusalDescriptor>;

export const RECEIPT_IN_PROGRESS_MESSAGE =
  "This receipt is being sent now, so nothing was queued. Reload to see whether it went out.";

function hasReceiptRefusalKey<T extends object>(
  table: T,
  key: string,
): key is keyof T & string {
  return Object.hasOwn(table, key);
}

export function describeReceiptResendRefusal(error: {
  code?: string;
  message: string;
}): PostingCommandRefusalDescriptor {
  const key = error.message.trim();

  if (hasReceiptRefusalKey(RECEIPT_RESEND_REFUSAL_MAP, key)) {
    return RECEIPT_RESEND_REFUSAL_MAP[key];
  }

  if (RECEIPT_RESEND_SENTENCES.has(key)) {
    return { status: 409, message: key, stale: error.code === "40001" };
  }

  const code = error.code ?? "";

  if (hasReceiptRefusalKey(RECEIPT_RESEND_CODE_REFUSALS, code)) {
    return RECEIPT_RESEND_CODE_REFUSALS[code];
  }

  const posting = describePostingCommandRefusal(
    error,
    "The receipt could not be queued. Retry with the same request.",
  );

  return posting.status === 500 ? { ...posting, status: 503 } : posting;
}
