import type { ContributionActionType } from "@asym/api/admin/contribution-operations/types";

const UNKNOWN_OUTCOME_TITLES: Partial<Record<ContributionActionType, string>> =
  {
    refund: "Refund may have been sent",
    resend_receipt: "Receipt may have been sent",
    approve_staged_gift: "Gift may have been approved",
    retry_staged_gift: "Retry may have been queued",
  };

export function unknownOutcomeTitle(
  actionType: ContributionActionType,
): string {
  return Object.hasOwn(UNKNOWN_OUTCOME_TITLES, actionType)
    ? (UNKNOWN_OUTCOME_TITLES[actionType] ?? "Change may have been made")
    : "Change may have been made";
}

export const UNKNOWN_DECISION_TITLES = {
  approve: "Correction may have been approved",
  reject: "Correction may have been rejected",
} as const;
