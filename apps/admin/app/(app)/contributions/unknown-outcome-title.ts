import type { ContributionActionType } from "@asym/api/admin/contribution-operations/types";

const UNKNOWN_OUTCOME_TITLES: Partial<Record<ContributionActionType, string>> =
  {
    refund: "Refund may have been sent",
    resend_receipt: "Receipt may have been sent",
    approve_staged_gift: "Gift may have been approved",
  };

const UNKNOWN_CHANGE_TITLE = "Change may have been made";

export function unknownOutcomeTitle(
  actionType: ContributionActionType,
): string {
  return Object.hasOwn(UNKNOWN_OUTCOME_TITLES, actionType)
    ? (UNKNOWN_OUTCOME_TITLES[actionType] ?? UNKNOWN_CHANGE_TITLE)
    : UNKNOWN_CHANGE_TITLE;
}

const HELD_WRITE_TITLES: Readonly<Record<string, string>> = {
  ...UNKNOWN_OUTCOME_TITLES,
};

export function heldWriteTitle(thing: string): string {
  return Object.hasOwn(HELD_WRITE_TITLES, thing)
    ? (HELD_WRITE_TITLES[thing] ?? UNKNOWN_CHANGE_TITLE)
    : UNKNOWN_CHANGE_TITLE;
}
