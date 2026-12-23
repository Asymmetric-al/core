import { legacyCorrectionAvailability } from "./action-availability";
import {
  REQUEST_CORRECTION_CAPABILITY,
  directContributionCapabilityForAction,
  isProviderGranularContributionAction,
  requiredCapabilitiesForContributionAction,
} from "./action-capabilities";
import { correctionRequiresApproval } from "./approval-policy";

import type { ContributionCapability } from "./action-capabilities";
import type { CorrectionApprovalPolicy } from "./approval-policy";
import type {
  CrmGiftInlineActionEntry,
  CrmGiftInlineActionType,
} from "@asym/database/types";

/**
 * Viewer- and policy-scoped availability shared by CRM inline actions and the
 * contribution-detail contract. Keeping this derivation in one module makes
 * the two entry surfaces authorized-identical by construction (issue #270).
 */

export const CRM_INLINE_CONTRIBUTION_ACTION_TYPES = [
  "amount_correction",
  "fund_correction",
  "resend_receipt",
  "approve_staged_gift",
  "refund",
] as const satisfies readonly CrmGiftInlineActionType[];

/** Direct capability required when the operation does not create a request. */
export const CONTRIBUTION_OPERATION_CAPABILITY: Record<
  CrmGiftInlineActionType,
  ContributionCapability
> = {
  amount_correction: directContributionCapabilityForAction("amount_correction"),
  fund_correction: directContributionCapabilityForAction("fund_correction"),
  resend_receipt: directContributionCapabilityForAction("resend_receipt"),
  approve_staged_gift: directContributionCapabilityForAction(
    "approve_staged_gift",
  ),
  refund: directContributionCapabilityForAction("refund"),
};

const CORRECTION_REQUEST_ACTION_TYPES = [
  "amount_correction",
  "fund_correction",
] as const;

type CorrectionRequestActionType =
  (typeof CORRECTION_REQUEST_ACTION_TYPES)[number];

export function isCorrectionRequestActionType(
  actionType: string,
): actionType is CorrectionRequestActionType {
  return CORRECTION_REQUEST_ACTION_TYPES.some((type) => type === actionType);
}

export function isContributionOperationActionType(
  actionType: string,
): actionType is CrmGiftInlineActionType {
  return CRM_INLINE_CONTRIBUTION_ACTION_TYPES.some(
    (type) => type === actionType,
  );
}

/**
 * Correction operations surface over immutable donation truth. Which viewer
 * can use each entry depends on whether policy routes it through a request or
 * permits direct application; the state availability itself remains open.
 */
export function buildCorrectionActionAvailability(options?: {
  isLineBasedGift?: boolean;
  isPostedLineBasedGift?: boolean;
}): CrmGiftInlineActionEntry[] {
  return CORRECTION_REQUEST_ACTION_TYPES.map((actionType) =>
    legacyCorrectionAvailability(actionType, options),
  );
}

/** Request-routed correction entries under the supplied tenant policy. */
export function buildCorrectionRequestAvailability(
  approvalPolicy: CorrectionApprovalPolicy,
  viewerCapabilities: readonly string[],
  options?: { isLineBasedGift?: boolean; isPostedLineBasedGift?: boolean },
): CrmGiftInlineActionEntry[] {
  return CORRECTION_REQUEST_ACTION_TYPES.flatMap((actionType) =>
    correctionRequiresApproval({
      actionType,
      policy: approvalPolicy,
      actorCapabilities: viewerCapabilities,
    })
      ? [legacyCorrectionAvailability(actionType, options)]
      : [],
  );
}

export function requiredCapabilitiesForContributionOperation(
  actionType: CrmGiftInlineActionType,
  approvalPolicy: CorrectionApprovalPolicy,
  viewerCapabilities: readonly string[],
): ContributionCapability[] {
  const mode = correctionRequiresApproval({
    actionType,
    policy: approvalPolicy,
    actorCapabilities: viewerCapabilities,
  })
    ? "request"
    : "direct";

  return requiredCapabilitiesForContributionAction(actionType, { mode });
}

export function viewerCanUseContributionOperation(input: {
  actionType: CrmGiftInlineActionType;
  approvalPolicy: CorrectionApprovalPolicy;
  viewerCapabilities: string[];
}): boolean {
  const requiredCapabilities = requiredCapabilitiesForContributionOperation(
    input.actionType,
    input.approvalPolicy,
    input.viewerCapabilities,
  );

  const approvalRequired = correctionRequiresApproval({
    actionType: input.actionType,
    policy: input.approvalPolicy,
    actorCapabilities: input.viewerCapabilities,
  });

  const executesAsApprovalRequest =
    approvalRequired &&
    requiredCapabilities.includes(REQUEST_CORRECTION_CAPABILITY);

  if (executesAsApprovalRequest) {
    // Provider-touching requests keep the stricter route gate: the requester
    // must hold both the direct capability and the request capability.
    if (isProviderGranularContributionAction(input.actionType)) {
      return requiredCapabilities.every((capability) =>
        input.viewerCapabilities.includes(capability),
      );
    }

    // Approval-gated corrections execute through the request path. Holding
    // only direct apply authority cannot create that request.
    return input.viewerCapabilities.includes(REQUEST_CORRECTION_CAPABILITY);
  }

  return requiredCapabilities.some((capability) =>
    input.viewerCapabilities.includes(capability),
  );
}
