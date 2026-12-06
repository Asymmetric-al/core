import type { ContributionActionType } from "@asym/api/admin/contribution-operations/types";

const UNKNOWN_OUTCOME_TITLES: Partial<Record<ContributionActionType, string>> =
  {
    refund: "Refund may have been sent",
    resend_receipt: "Receipt may have been sent",
    approve_staged_gift: "Gift may have been approved",
    retry_staged_gift: "Retry may have been queued",
  };

const UNKNOWN_CHANGE_TITLE = "Change may have been made";

export function unknownOutcomeTitle(
  actionType: ContributionActionType,
): string {
  return Object.hasOwn(UNKNOWN_OUTCOME_TITLES, actionType)
    ? (UNKNOWN_OUTCOME_TITLES[actionType] ?? UNKNOWN_CHANGE_TITLE)
    : UNKNOWN_CHANGE_TITLE;
}

export const UNKNOWN_DECISION_TITLES = {
  approve: "Correction may have been approved",
  reject: "Correction may have been rejected",
} as const;

export function correctionDecisionThing(decision: "approve" | "reject") {
  return `correction-${decision}`;
}

const HELD_WRITE_TITLES: Readonly<Record<string, string>> = {
  ...UNKNOWN_OUTCOME_TITLES,
  [correctionDecisionThing("approve")]: UNKNOWN_DECISION_TITLES.approve,
  [correctionDecisionThing("reject")]: UNKNOWN_DECISION_TITLES.reject,
};

export function heldWriteTitle(thing: string): string {
  return Object.hasOwn(HELD_WRITE_TITLES, thing)
    ? (HELD_WRITE_TITLES[thing] ?? UNKNOWN_CHANGE_TITLE)
    : UNKNOWN_CHANGE_TITLE;
}
