import { getContributionActionRiskLevel } from "../contribution-operations/policy";

import type { ContributionBatchRiskLevel } from "./types";
import type { ContributionActionType } from "../contribution-operations/types";

const PREVIEW_SKIPPABLE_LOW_RISK_ACTIONS = new Set<ContributionActionType>([
  "resend_receipt",
]);

export function getBulkContributionActionRiskLevel(
  actionType: ContributionActionType,
): ContributionBatchRiskLevel {
  return getContributionActionRiskLevel(actionType) === "low" ? "low" : "high";
}

export function isBulkPreviewSkippable(
  actionType: ContributionActionType,
): boolean {
  return PREVIEW_SKIPPABLE_LOW_RISK_ACTIONS.has(actionType);
}

export function getBulkContributionActionPolicy(
  actionType: ContributionActionType,
) {
  const riskLevel = getBulkContributionActionRiskLevel(actionType);

  return {
    actionType,
    riskLevel,
    requiresConfirmation: true,
    requiresPreview: riskLevel === "high",
    backgroundRequired: riskLevel === "high",
    previewSkippable: isBulkPreviewSkippable(actionType),
  };
}
