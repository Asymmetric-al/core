import type {
  SharedContributionPaymentStatus,
  SharedContributionPostingState,
  SharedContributionReceiptDue,
  SharedContributionReceiptStatus,
  SharedContributionRowFields,
} from "@asym/database/types";

export type SharedGiftStatus =
  | SharedContributionPaymentStatus
  | "needs_review"
  | "ready_to_post";

export interface SharedGiftStateInput {
  intakeFormat: string | null | undefined;
  stagedStatus: string | null | undefined;
  isPosted: boolean;
}

export function isLineBasedIntake(intakeFormat: string | null | undefined) {
  return intakeFormat === "line_based";
}

const POSTING_STATES = new Map<string, SharedContributionPostingState>([
  ["received", "needs_review"],
  ["needs_review", "needs_review"],
  ["ready_to_post", "ready_to_post"],
  ["posted", "posted"],
  ["refunded", "closed"],
  ["voided", "closed"],
  ["failed", "closed"],
]);

export function deriveSharedPostingState({
  intakeFormat,
  stagedStatus,
  isPosted,
}: SharedGiftStateInput): SharedContributionPostingState | undefined {
  if (!isLineBasedIntake(intakeFormat)) {
    return undefined;
  }

  if (isPosted) {
    return "posted";
  }

  return stagedStatus ? POSTING_STATES.get(stagedStatus) : undefined;
}

export function isSharedGiftDatePending(input: {
  intakeFormat: string | null | undefined;
  postingState: SharedContributionPostingState | undefined;
  giftDate: string;
  stagedGiftDate: string | null | undefined;
}): boolean {
  if (!input.giftDate) {
    return true;
  }

  return (
    isLineBasedIntake(input.intakeFormat) &&
    input.postingState !== "posted" &&
    !input.stagedGiftDate
  );
}

const RETURNED_OR_UNPAID = new Set<SharedContributionPaymentStatus>([
  "failed",
  "refunded",
  "reversed",
]);

export function deriveSharedReceiptDue(input: {
  intakeFormat: string | null | undefined;
  postingState: SharedContributionPostingState | undefined;
  paymentStatus: SharedContributionPaymentStatus;
  receiptStatus: SharedContributionReceiptStatus;
}): SharedContributionReceiptDue | undefined {
  if (input.receiptStatus !== "pending") {
    return undefined;
  }

  if (input.intakeFormat === "legacy_header") {
    return "not_due";
  }

  if (!isLineBasedIntake(input.intakeFormat)) {
    return undefined;
  }

  return input.postingState === "closed" ||
    RETURNED_OR_UNPAID.has(input.paymentStatus)
    ? "not_due"
    : "not_yet";
}

type GiftStateFields = Pick<
  SharedContributionRowFields,
  "paymentStatus" | "postingState"
>;

export function sharedGiftStatus({
  paymentStatus,
  postingState,
}: GiftStateFields): SharedGiftStatus {
  return paymentStatus === "completed" &&
    (postingState === "needs_review" || postingState === "ready_to_post")
    ? postingState
    : paymentStatus;
}

export function openReviewReason(
  { postingState }: Pick<SharedContributionRowFields, "postingState">,
  reviewReason: string | null | undefined,
): string | null {
  return postingState === "posted" || postingState === "closed"
    ? null
    : (reviewReason ?? null);
}

export function sharedGiftMoneyBucket(
  shared: GiftStateFields,
): "received" | "pending" | null {
  const status = sharedGiftStatus(shared);

  if (status === "completed") {
    return shared.postingState === "closed" ? null : "received";
  }

  return status === "pending" ||
    status === "needs_review" ||
    status === "ready_to_post"
    ? "pending"
    : null;
}
