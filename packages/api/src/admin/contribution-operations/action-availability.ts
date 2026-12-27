import {
  CLOSED_RETURNED_GIFT_NEXT_STEP,
  CLOSED_RETURNED_GIFT_REASON,
  getContributionReceiptSendBlock,
  isClosedReturnedLineBasedGift,
  isCompletedContributionPaymentStatus,
  NO_STAGED_GIFT_NEXT_STEP,
  NO_STAGED_GIFT_REASON,
} from "./catalog";
import { getContributionActionRiskLevel } from "./policy";
import { isObjectValue } from "../../shared/json-coerce";

import type { ContributionActionType, ContributionRiskLevel } from "./types";

/**
 * Server-computed action availability (ADR-CD-017 / ADR-CD-018).
 *
 * The backend is the authority for which gift actions are valid. The UI never
 * infers availability from local state; it renders `available` actions and
 * explains blocked ones using `blockedReason` and `nextStep` product language.
 */
export interface ContributionActionAvailability {
  actionType: ContributionActionType;
  available: boolean;
  blockedReason: string | null;
  nextStep: string | null;
  riskLevel: ContributionRiskLevel;
}

export interface ActionAvailabilityStagedGiftInput {
  id: string;
  status: string | null;
  receiptStatus: string | null;
  giftDate?: string | null;
  paidAt?: string | null;
}

export type LineBasedRefundApprovalBlock =
  | "reserved_or_pending"
  | "refunded"
  | { recoveryReason: string }
  | null;

export interface BuildContributionActionAvailabilityInput {
  stagedGift: ActionAvailabilityStagedGiftInput | null;
  donorId?: string | null;
  paymentStatus: string | null;
  isLineBasedGift?: boolean;
  isPostedLineBasedGift?: boolean;
  lineBasedRefundApprovalBlock?: LineBasedRefundApprovalBlock;
  /** Refund context: original amount, refunded so far, provider charge. */
  refund?: {
    amountCents: number;
    refundedAmountCents: number;
    hasProviderCharge: boolean;
  };
}

export const DONOR_REQUIRED_APPROVAL_REASON =
  "This gift needs a linked donor before it can be posted.";

export const DONOR_REQUIRED_APPROVAL_NEXT_STEP =
  "A staff member who can apply contribution corrections must use Link donor to link this gift to its donor before it can be approved and posted.";

export const GIFT_DATE_ZONE_MISSING_APPROVAL_REASON =
  "This gift's date cannot be set yet because its legal entity has no tax time zone.";

export const GIFT_DATE_ZONE_MISSING_APPROVAL_NEXT_STEP =
  "A staff member who can manage payment accounts must set the legal entity's tax time zone in Payments settings. The gift is then dated from its own payment time and can be approved and posted.";

export const GIFT_DATE_PAYMENT_TIME_UNKNOWN_APPROVAL_REASON =
  "This gift's date cannot be set because no payment record says when it was paid.";

export const GIFT_DATE_PAYMENT_TIME_UNKNOWN_APPROVAL_NEXT_STEP =
  "Check the payment with the payment provider. The gift cannot be posted until the time of its payment is on record.";

export const RETIRED_CRM_POSTING_REASON =
  "CRM posting actions are unavailable because external CRM posting is no longer an active product workflow. Treat the recorded posting state as historical evidence. Current CRM data is maintained in Asym; any future provider recovery requires a new audited integration workflow.";

export const POSTED_GIFT_MUTATION_UNAVAILABLE_REASON =
  "Direct legacy refunds and corrections are disabled for posted gifts. Use the Posted gift requests panel on the contribution detail screen.";

export const POSTED_GIFT_MUTATION_UNAVAILABLE_NEXT_STEP =
  "Open the Posted gift requests panel on the contribution detail screen to request posted-gift corrections or refunds.";

export const UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON =
  "Allocation review can change designations before posting, but the gift total must stay the same.";

export const UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_NEXT_STEP =
  "Ask a staff member with permission to apply corrections to use the allocation review API.";

export const LEGACY_REFUND_RETIRED_REASON =
  "Direct legacy refunds are retired. Approve and post eligible gifts, then use the Posted gift requests panel on the contribution detail screen for refunds.";

export const LEGACY_REFUND_RETIRED_NEXT_STEP =
  "Approve and post eligible gifts, then open the Posted gift requests panel on the contribution detail screen to request a refund.";

export const LEGACY_CORRECTION_RETIRED_REASON =
  "Direct legacy corrections are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections, or allocation review before posting.";

export const LEGACY_CORRECTION_RETIRED_NEXT_STEP =
  "Open the Posted gift requests panel on the contribution detail screen for posted gifts, or use allocation review before approving and posting.";

export const LEGACY_CORRECTION_ACTION_TYPES = [
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "allocation_correction",
  "receipt_correction",
  "statement_correction",
  "payment_state_correction",
] as const;

export type LegacyCorrectionActionType =
  (typeof LEGACY_CORRECTION_ACTION_TYPES)[number];

export const LINE_BASED_REFUND_APPROVAL_BLOCKED_RESERVED_REASON =
  "A refund has been reserved or is in progress for this gift, so it cannot be approved or posted. It remains received and not counted.";

export const LINE_BASED_REFUND_APPROVAL_BLOCKED_DONE_REASON =
  "This gift has already been refunded, voided, or closed, so it cannot be approved or posted. It remains received and not counted.";

export const LINE_BASED_REFUND_APPROVAL_BLOCKED_NEXT_STEP =
  "Reconcile the refund attempt before posting; the gift remains received and not counted.";

function entry<TAction extends ContributionActionType>(
  actionType: TAction,
  result:
    | { available: true }
    | { available: false; blockedReason: string; nextStep: string },
) {
  return {
    actionType,
    available: result.available,
    blockedReason: result.available ? null : result.blockedReason,
    nextStep: result.available ? null : result.nextStep,
    riskLevel: getContributionActionRiskLevel(actionType),
  };
}

function blockedAsClosedReturnedGift(
  actionType: ContributionActionType,
): ContributionActionAvailability {
  return entry(actionType, {
    available: false,
    blockedReason: CLOSED_RETURNED_GIFT_REASON,
    nextStep: CLOSED_RETURNED_GIFT_NEXT_STEP,
  });
}

/**
 * A gift without a staged gift is valid read-only financial truth — never
 * describe the donation itself as missing or invalid (issue #258).
 */
function blockedWithoutStagedGift(
  actionType: ContributionActionType,
): ContributionActionAvailability {
  return entry(actionType, {
    available: false,
    blockedReason: NO_STAGED_GIFT_REASON,
    nextStep: NO_STAGED_GIFT_NEXT_STEP,
  });
}

function donorRelinkAvailability(
  stagedGift: ActionAvailabilityStagedGiftInput,
  donorId: string | null | undefined,
  isLineBasedGift: boolean,
): ContributionActionAvailability[] {
  if (!isLineBasedGift || donorId !== null) {
    return [];
  }

  const awaitingReview =
    stagedGift.status === "received" || stagedGift.status === "needs_review";

  return awaitingReview ? [entry("donor_relink", { available: true })] : [];
}

function approveAvailability(
  stagedGift: ActionAvailabilityStagedGiftInput | null,
  lineBasedRefundApprovalBlock: LineBasedRefundApprovalBlock = null,
  donorId?: string | null,
  isLineBasedGift = false,
): ContributionActionAvailability {
  if (!stagedGift) {
    return blockedWithoutStagedGift("approve_staged_gift");
  }

  if (
    stagedGift.status === "received" ||
    stagedGift.status === "needs_review"
  ) {
    if (
      Boolean(lineBasedRefundApprovalBlock) &&
      lineBasedRefundApprovalBlock !== "refunded"
    ) {
      return entry("approve_staged_gift", {
        available: false,
        blockedReason: isObjectValue(lineBasedRefundApprovalBlock)
          ? lineBasedRefundApprovalBlock.recoveryReason
          : LINE_BASED_REFUND_APPROVAL_BLOCKED_RESERVED_REASON,
        nextStep: LINE_BASED_REFUND_APPROVAL_BLOCKED_NEXT_STEP,
      });
    }

    if (lineBasedRefundApprovalBlock === "refunded") {
      return entry("approve_staged_gift", {
        available: false,
        blockedReason: LINE_BASED_REFUND_APPROVAL_BLOCKED_DONE_REASON,
        nextStep: LINE_BASED_REFUND_APPROVAL_BLOCKED_NEXT_STEP,
      });
    }

    if (donorId === null) {
      return entry("approve_staged_gift", {
        available: false,
        blockedReason: DONOR_REQUIRED_APPROVAL_REASON,
        nextStep: DONOR_REQUIRED_APPROVAL_NEXT_STEP,
      });
    }

    if (isLineBasedGift && stagedGift.giftDate === null) {
      return entry(
        "approve_staged_gift",
        stagedGift.paidAt
          ? {
              available: false,
              blockedReason: GIFT_DATE_ZONE_MISSING_APPROVAL_REASON,
              nextStep: GIFT_DATE_ZONE_MISSING_APPROVAL_NEXT_STEP,
            }
          : {
              available: false,
              blockedReason: GIFT_DATE_PAYMENT_TIME_UNKNOWN_APPROVAL_REASON,
              nextStep: GIFT_DATE_PAYMENT_TIME_UNKNOWN_APPROVAL_NEXT_STEP,
            },
      );
    }

    return entry("approve_staged_gift", { available: true });
  }

  return entry("approve_staged_gift", {
    available: false,
    blockedReason: `This gift is not awaiting finance review (current workflow state: ${
      stagedGift.status?.replaceAll("_", " ") ?? "unknown"
    }).`,
    nextStep:
      "Approval is only needed while a gift is received or needs review.",
  });
}

export function receiptAvailability(
  stagedGift: ActionAvailabilityStagedGiftInput,
  paymentStatus: string | null,
  isLineBasedGift: boolean,
): ContributionActionAvailability {
  // Shared with the Hub's bulk receipt dialog so its counts match this rule.
  const block = getContributionReceiptSendBlock({
    receiptStatus: stagedGift.receiptStatus,
    paymentStatus,
    isLineBasedGift,
    stagedGiftStatus: stagedGift.status,
  });

  if (block) {
    return entry("resend_receipt", { available: false, ...block });
  }

  return entry("resend_receipt", { available: true });
}

export function legacyCorrectionAvailability<
  TAction extends LegacyCorrectionActionType,
>(
  actionType: TAction,
  options?: { isLineBasedGift?: boolean; isPostedLineBasedGift?: boolean },
) {
  if (options?.isPostedLineBasedGift === true) {
    return entry(actionType, {
      available: false,
      blockedReason: POSTED_GIFT_MUTATION_UNAVAILABLE_REASON,
      nextStep: POSTED_GIFT_MUTATION_UNAVAILABLE_NEXT_STEP,
    });
  }

  if (options?.isLineBasedGift === true) {
    return entry(actionType, {
      available: false,
      blockedReason: UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON,
      nextStep: UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_NEXT_STEP,
    });
  }

  return entry(actionType, {
    available: false,
    blockedReason: LEGACY_CORRECTION_RETIRED_REASON,
    nextStep: LEGACY_CORRECTION_RETIRED_NEXT_STEP,
  });
}

function refundAvailability(
  paymentStatus: string | null,
  refund: NonNullable<BuildContributionActionAvailabilityInput["refund"]>,
  isPostedLineBasedGift: boolean,
): ContributionActionAvailability {
  if (
    !isCompletedContributionPaymentStatus(paymentStatus) &&
    paymentStatus !== "refunded"
  ) {
    return entry("refund", {
      available: false,
      blockedReason: "Only completed payments can be refunded.",
      nextStep: "Refunds become available once the gift payment completes.",
    });
  }

  if (!refund.hasProviderCharge) {
    return entry("refund", {
      available: false,
      blockedReason:
        "This gift has no payment provider charge to refund against.",
      nextStep: isPostedLineBasedGift
        ? "Offline posted gifts cannot be refunded through a payment provider. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections."
        : "Offline gifts cannot be refunded through a payment provider.",
    });
  }

  const remaining = refund.amountCents - refund.refundedAmountCents;

  if (remaining <= 0) {
    return entry("refund", {
      available: false,
      blockedReason: "This gift is already fully refunded.",
      nextStep: "No refundable amount remains on this gift.",
    });
  }

  if (isPostedLineBasedGift) {
    return entry("refund", {
      available: false,
      blockedReason: POSTED_GIFT_MUTATION_UNAVAILABLE_REASON,
      nextStep: POSTED_GIFT_MUTATION_UNAVAILABLE_NEXT_STEP,
    });
  }

  return entry("refund", {
    available: false,
    blockedReason: LEGACY_REFUND_RETIRED_REASON,
    nextStep: LEGACY_REFUND_RETIRED_NEXT_STEP,
  });
}

export function buildContributionActionAvailability(
  input: BuildContributionActionAvailabilityInput,
): ContributionActionAvailability[] {
  const { stagedGift, paymentStatus } = input;

  const refund = input.refund ?? {
    amountCents: 0,
    refundedAmountCents: 0,
    hasProviderCharge: false,
  };

  const isLineBasedGift = input.isLineBasedGift === true;
  const isPostedLineBasedGift = input.isPostedLineBasedGift === true;

  const lineBasedRefundApprovalBlock =
    input.lineBasedRefundApprovalBlock ?? null;

  const legacyCorrectionEntries = LEGACY_CORRECTION_ACTION_TYPES.map(
    (actionType) =>
      legacyCorrectionAvailability(actionType, {
        isLineBasedGift,
        isPostedLineBasedGift,
      }),
  );

  if (
    stagedGift &&
    isClosedReturnedLineBasedGift({
      isLineBasedGift,
      stagedGiftStatus: stagedGift.status,
    })
  ) {
    return [
      blockedAsClosedReturnedGift("approve_staged_gift"),
      blockedAsClosedReturnedGift("resend_receipt"),
      blockedAsClosedReturnedGift("refund"),
      ...legacyCorrectionEntries,
    ];
  }

  if (!stagedGift) {
    return [
      approveAvailability(null, lineBasedRefundApprovalBlock),
      blockedWithoutStagedGift("resend_receipt"),
      refundAvailability(paymentStatus, refund, isPostedLineBasedGift),
      ...legacyCorrectionEntries,
    ];
  }

  return [
    approveAvailability(
      stagedGift,
      lineBasedRefundApprovalBlock,
      input.donorId,
      isLineBasedGift,
    ),
    ...donorRelinkAvailability(stagedGift, input.donorId, isLineBasedGift),
    receiptAvailability(stagedGift, paymentStatus, isLineBasedGift),
    refundAvailability(paymentStatus, refund, isPostedLineBasedGift),
    ...legacyCorrectionEntries,
  ];
}
