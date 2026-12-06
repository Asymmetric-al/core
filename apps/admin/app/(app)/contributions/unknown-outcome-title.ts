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

const DECISIONS = ["approve", "reject"] as const;

export function correctionDecisionThing(
  decision: (typeof DECISIONS)[number],
  requestId: string,
) {
  return `correction-${decision}:${requestId}`;
}

const HELD_WRITE_TITLES: Readonly<Record<string, string>> = {
  ...UNKNOWN_OUTCOME_TITLES,
};

export function heldWriteTitle(thing: string): string {
  const decision = DECISIONS.find((candidate) =>
    thing.startsWith(correctionDecisionThing(candidate, "")),
  );
  if (decision) return UNKNOWN_DECISION_TITLES[decision];
  return Object.hasOwn(HELD_WRITE_TITLES, thing)
    ? (HELD_WRITE_TITLES[thing] ?? UNKNOWN_CHANGE_TITLE)
    : UNKNOWN_CHANGE_TITLE;
}
