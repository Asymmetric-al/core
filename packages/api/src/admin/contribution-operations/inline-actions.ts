import { resolveCorrectionApprovalPolicy } from "./approval-policy";
import {
  buildCorrectionActionAvailability,
  CONTRIBUTION_OPERATION_CAPABILITY,
  isContributionOperationActionType,
  isCorrectionRequestActionType,
  viewerCanUseContributionOperation,
} from "./viewer-action-availability";

import type { ContributionActionAvailability } from "./action-availability";
import type { CorrectionApprovalPolicy } from "./approval-policy";
import type {
  CrmGiftInlineActionEntry,
  CrmGiftInlineActions,
  CrmGiftInlineActionType,
} from "@asym/database/types";

/**
 * Inline operation parity (issue #270, ADR-CD-033).
 *
 * CRM gift rows surface the same contribution-detail operations inline.
 * Entries reuse the shared availability derivation verbatim so blocked
 * reasons, next steps, and risk levels match contribution detail exactly,
 * then get filtered to what the viewer's capabilities allow (ADR-CD-024).
 * The viewer/policy-dependent pieces live in `viewer-action-availability`
 * and are shared with the detail viewer projection.
 */

/** Capability a viewer needs before an operation is surfaced inline. */
export const INLINE_ACTION_CAPABILITY = {
  ...CONTRIBUTION_OPERATION_CAPABILITY,
};

/**
 * Only low-risk workflow actions are ever promoted to the row's single
 * next-best slot. High-risk operations (corrections, refunds) always stay
 * behind the grouped menu and the operation shell.
 */
const NEXT_BEST_PRIORITY: CrmGiftInlineActionType[] = [
  "approve_staged_gift",
  "resend_receipt",
];

export function isInlineContributionActionType(
  actionType: string,
): actionType is CrmGiftInlineActionType {
  return isContributionOperationActionType(actionType);
}

export function pickNextBestInlineContributionAction(
  entries: CrmGiftInlineActionEntry[],
): CrmGiftInlineActionType | null {
  for (const actionType of NEXT_BEST_PRIORITY) {
    const entry = entries.find(
      (candidate) => candidate.actionType === actionType,
    );

    if (entry?.available) {
      return actionType;
    }
  }

  return null;
}

export interface BuildInlineContributionActionsInput {
  /** Shared state availability — the same derivation contribution detail uses. */
  availability: ContributionActionAvailability[];
  providerPaymentIntentId: string | null;
  providerChargeId?: string | null;
  /**
   * Tenant correction approval policy. When omitted, use the same conservative
   * default as the executor so request-only inline actions do not overpromise.
   */
  approvalPolicy?: CorrectionApprovalPolicy | null;
  viewerCapabilities: string[];
  isLineBasedGift?: boolean;
  isPostedLineBasedGift?: boolean;
}

export function buildInlineContributionActions(
  input: BuildInlineContributionActionsInput,
): CrmGiftInlineActions {
  const approvalPolicy =
    input.approvalPolicy ?? resolveCorrectionApprovalPolicy(null);

  const workflowEntries = input.availability
    .filter(
      (
        entry,
      ): entry is ContributionActionAvailability & CrmGiftInlineActionEntry =>
        isInlineContributionActionType(entry.actionType),
    )
    .filter((entry) => !isCorrectionRequestActionType(entry.actionType));

  const correctionEntries = buildCorrectionActionAvailability({
    isLineBasedGift: input.isLineBasedGift,
    isPostedLineBasedGift: input.isPostedLineBasedGift,
  });

  const allEntries: CrmGiftInlineActionEntry[] = [
    ...correctionEntries,
    ...workflowEntries,
  ];

  const entries = allEntries.filter((entry) =>
    viewerCanUseContributionOperation({
      actionType: entry.actionType,
      approvalPolicy,
      viewerCapabilities: input.viewerCapabilities,
    }),
  );

  return {
    nextBestActionType: pickNextBestInlineContributionAction(entries),
    entries,
  };
}
