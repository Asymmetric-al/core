import { APPROVE_CORRECTION_CAPABILITY } from "./action-capabilities";
import { isHighRiskContributionAction } from "./policy";
import { CONTRIBUTION_ACTION_TYPES } from "./types";
import type { ContributionActionType } from "./types";

export type CorrectionApprovalOwnershipMode =
  | "no_approval_required"
  | "one_approver"
  | "separation_of_duties";

export interface CorrectionApprovalPolicy {
  ownershipMode: CorrectionApprovalOwnershipMode;
  /** Action types whose approval gate the tenant explicitly suppressed. */
  suppressedGates: ContributionActionType[];
  /** Action types that always require approval, even when suppressed. */
  strongerApprovalCategories: ContributionActionType[];
  /** Hours before a pending request reminds eligible approvers (#262). */
  reminderHours: number;
  /** Hours before a pending request escalates; null disables escalation. */
  escalationHours: number | null;
  secondApproverAmountCents: number | null;
}

export interface ContributionMoney {
  giftCents: number;
  refundedCents: number;
  proposedCents: number | null;
  currency: string;
}

export interface CorrectionApprovalPolicyRow {
  ownership_mode?: string | null;
  suppressed_gates?: string[] | null;
  stronger_approval_categories?: string[] | null;
  reminder_hours?: number | null;
  escalation_hours?: number | null;
  second_approver_amount_cents?: number | null;
}

const DEFAULT_OWNERSHIP_MODE: CorrectionApprovalOwnershipMode = "one_approver";

function ownershipModeFor(
  mode: CorrectionApprovalPolicyRow["ownership_mode"],
): CorrectionApprovalOwnershipMode {
  if (mode === "no_approval_required" || mode === "one_approver") {
    return mode;
  }

  return "separation_of_duties";
}

const CONTRIBUTION_ACTION_TYPE_SET = new Set<string>(CONTRIBUTION_ACTION_TYPES);

function normalizeActionTypes(
  values: string[] | null | undefined,
): ContributionActionType[] {
  return (values ?? []).filter((value): value is ContributionActionType =>
    CONTRIBUTION_ACTION_TYPE_SET.has(value),
  );
}

export function resolveCorrectionApprovalPolicy(
  row: CorrectionApprovalPolicyRow | null | undefined,
): CorrectionApprovalPolicy {
  return {
    ownershipMode: row
      ? ownershipModeFor(row.ownership_mode)
      : DEFAULT_OWNERSHIP_MODE,
    suppressedGates: normalizeActionTypes(row?.suppressed_gates),
    strongerApprovalCategories: normalizeActionTypes(
      row?.stronger_approval_categories,
    ),
    reminderHours: row?.reminder_hours ?? 24,
    escalationHours: row?.escalation_hours ?? null,
    secondApproverAmountCents: row?.second_approver_amount_cents ?? null,
  };
}

const SECOND_APPROVER_AMOUNT_CURRENCY = "usd";

function moneyMoved(actionType: string, money: ContributionMoney): number {
  const proposed = money.proposedCents ?? 0;

  if (actionType === "refund") {
    return money.refundedCents + proposed;
  }

  return actionType === "amount_correction"
    ? Math.max(money.giftCents, proposed)
    : money.giftCents;
}

export const AMOUNT_GOVERNED_ACTIONS: ReadonlySet<string> = new Set([
  "refund",
  "amount_correction",
  "fund_correction",
  "designation_correction",
  "payment_state_correction",
  "imported_void",
]);

export function isAboveSecondApproverAmount(input: {
  actionType: string;
  policy: {
    secondApproverAmountCents: number | null;
    suppressedGates: readonly string[];
  };
  money: ContributionMoney;
}): boolean {
  const { actionType, money, policy } = input;

  if (
    policy.secondApproverAmountCents === null ||
    !AMOUNT_GOVERNED_ACTIONS.has(actionType) ||
    policy.suppressedGates.includes(actionType)
  ) {
    return false;
  }

  return (
    money.currency.toLowerCase() !== SECOND_APPROVER_AMOUNT_CURRENCY ||
    moneyMoved(actionType, money) > policy.secondApproverAmountCents
  );
}

/**
 * Whether a correction must go through a correction request instead of
 * applying immediately. Server-side enforcement; UI state is advisory only.
 */
export function correctionRequiresApproval(input: {
  actionType: ContributionActionType;
  policy: CorrectionApprovalPolicy;
  actorCapabilities: readonly string[];
  money?: ContributionMoney;
}): boolean {
  const { actionType, actorCapabilities, money, policy } = input;

  if (actionType === "donor_relink") {
    return false;
  }

  if (policy.strongerApprovalCategories.includes(actionType)) {
    return true;
  }

  if (!isHighRiskContributionAction(actionType)) {
    return false;
  }

  if (money && isAboveSecondApproverAmount({ actionType, policy, money })) {
    return true;
  }

  if (
    policy.ownershipMode === "no_approval_required" ||
    policy.suppressedGates.includes(actionType)
  ) {
    return false;
  }

  return (
    policy.ownershipMode === "separation_of_duties" ||
    !actorCapabilities.includes(APPROVE_CORRECTION_CAPABILITY)
  );
}
