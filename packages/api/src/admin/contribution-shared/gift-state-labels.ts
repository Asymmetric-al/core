import { formatMoney, isSupportedCurrency } from "../../money";
import {
  receiptDeliveryCoarseStatus,
  receiptDeliveryLabel,
} from "./receipt-delivery-state";
import type { ReceiptDeliveryState } from "./receipt-delivery-state";
import {
  SHARED_PAYMENT_STATUS_LABELS,
  SHARED_RECEIPT_STATUS_LABELS,
} from "./row-contract";

import type { SharedGiftStatus } from "./gift-state";
import type {
  SharedContributionReceiptDue,
  SharedContributionReceiptStatus,
  SharedContributionRowFields,
} from "@asym/database/types";

export const SHARED_GIFT_STATUS_LABELS: Record<SharedGiftStatus, string> = {
  ...SHARED_PAYMENT_STATUS_LABELS,
  needs_review: "Needs review",
  ready_to_post: "Ready to post",
};

export const SHARED_RECEIPT_DUE_LABELS: Record<
  SharedContributionReceiptDue,
  string
> = {
  not_yet: "Not yet",
  not_due: "Not due",
};

export const SHARED_NO_GIFT_DATE_LABEL = "No gift date yet";

export const SHARED_RECORDED_OUTSIDE_ASYM_LABEL = "Recorded outside Asym";

export const SHARED_NO_RECEIPT_FROM_ASYM_LABEL = "No receipt from Asym";

export interface SharedGiftDateText {
  date: string;
  started: string | null;
}

export interface SharedReceiptDisplay {
  status: SharedContributionReceiptStatus;
  label: string;
}

export function sharedGiftDateText(
  shared: Pick<SharedContributionRowFields, "giftDate" | "giftDatePending">,
  format: (giftDate: string) => string,
): SharedGiftDateText {
  if (!shared.giftDate) {
    return { date: SHARED_NO_GIFT_DATE_LABEL, started: null };
  }

  return shared.giftDatePending
    ? {
        date: SHARED_NO_GIFT_DATE_LABEL,
        started: `Started ${format(shared.giftDate)}`,
      }
    : { date: format(shared.giftDate), started: null };
}

export function sharedGiftDatePhrase(
  shared: Pick<SharedContributionRowFields, "giftDate" | "giftDatePending">,
  format: (giftDate: string) => string,
): string {
  if (!shared.giftDate) {
    return "(no gift date yet)";
  }

  return shared.giftDatePending
    ? `(no gift date yet, started ${format(shared.giftDate)})`
    : `on ${format(shared.giftDate)}`;
}

export function sharedReceiptDisplay(
  shared: Pick<
    SharedContributionRowFields,
    "receiptStatus" | "receiptDue" | "recordedOutsideAsym"
  >,
  delivery: ReceiptDeliveryState | null | undefined,
): SharedReceiptDisplay {
  if (shared.recordedOutsideAsym) {
    return {
      status: "not_sent",
      label: SHARED_NO_RECEIPT_FROM_ASYM_LABEL,
    };
  }

  if (delivery) {
    return {
      status: receiptDeliveryCoarseStatus(delivery.state),
      label: receiptDeliveryLabel(delivery),
    };
  }

  if (shared.receiptDue) {
    return {
      status: "not_sent",
      label: SHARED_RECEIPT_DUE_LABELS[shared.receiptDue],
    };
  }

  return {
    status: shared.receiptStatus,
    label: SHARED_RECEIPT_STATUS_LABELS[shared.receiptStatus],
  };
}

function disputeAmount(minorUnits: number, code: string): string {
  return isSupportedCurrency(code)
    ? formatMoney(minorUnits, code, "en-US")
    : `${minorUnits} ${code} minor units`;
}

export function sharedDisputeLabel({
  dispute,
}: Pick<SharedContributionRowFields, "dispute">): string | null {
  if (!dispute) {
    return null;
  }

  const amount = disputeAmount(dispute.amountCents, dispute.currencyCode);

  return dispute.state === "open"
    ? `Dispute open · ${amount} held`
    : `Dispute lost · ${amount}`;
}

export function sharedDisputeExcessText({
  dispute,
}: Pick<SharedContributionRowFields, "dispute">): string | null {
  if (dispute?.disputedCents === undefined) {
    return null;
  }

  const { amountCents, currencyCode, disputedCents } = dispute;

  const money = (minorUnits: number) => disputeAmount(minorUnits, currencyCode);
  const when = dispute.state === "open" ? "opened" : "was lost";

  return `${money(disputedCents)} disputed, ${money(amountCents)} of it from this gift. The remaining ${money(disputedCents - amountCents)} exceeded the gift balance when each dispute ${when}.`;
}

const REVIEW_REASON_LABELS = new Map<string, string>([
  ["awaiting_review", "Waiting for a finance review"],
  ["held", "Held for a check"],
  ["donor_match_missing", "No matching donor record"],
  ["allocation_missing", "No fund or missionary chosen"],
]);

const SYSTEM_REVIEW_SENTENCES = new Set(["Refund failed after confirmation"]);

const NEEDS_A_REVIEW = "Needs a review";

function reviewCodesLabel(reason: string): string {
  const labels = reason
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean)
    .map((code) => REVIEW_REASON_LABELS.get(code) ?? NEEDS_A_REVIEW);

  return [...new Set(labels)].join(", ") || NEEDS_A_REVIEW;
}

export function sharedReviewReasonLabel(reason: string): string {
  const note = reason.trim();

  return /[^\s,]\s+[^\s,]/.test(note) ? note : reviewCodesLabel(note);
}

export function sharedReviewReasonSummary(reason: string | null): string {
  const sentence = reason?.trim() ?? "";

  return SYSTEM_REVIEW_SENTENCES.has(sentence)
    ? sentence
    : reviewCodesLabel(sentence);
}
