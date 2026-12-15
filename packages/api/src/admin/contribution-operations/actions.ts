/**
 * Contribution command executor.
 *
 * HTTP and stored correction requests still carry `actionType` plus a JSON
 * payload bag. Adapters parse that bag into `ContributionCommand` before
 * calling this function. Action bodies live in internal handlers; this
 * module owns permission, normalize, reason/confirmation, and dispatch.
 */

import { executeDonorRelink, executeResendReceipt } from "./action-handlers";
import {
  assertActorPermissions,
  assertReasonAndConfirmation,
  commandActionType,
  isApprovalRequestAction,
  isCorrectionAction,
  normalizeActionInput,
  requiresCorrectionApproval,
} from "./action-runtime";
import { getContributionActionPolicy } from "./policy";
import { ApiHttpError } from "../../shared/http-errors";

import type {
  ContributionActionResult,
  ExecuteContributionActionInput,
} from "./types";

export const RETIRED_LEGACY_REFUND_MESSAGE =
  "Legacy direct refunds are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift refunds.";

export const RETIRED_LEGACY_CORRECTION_MESSAGE =
  "Legacy contribution corrections are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections, or allocation review before posting.";

export async function executeContributionAction<TContribution = unknown>(
  rawInput: ExecuteContributionActionInput<TContribution>,
): Promise<ContributionActionResult<TContribution>> {
  const actionType = commandActionType(rawInput);

  const policy = getContributionActionPolicy({
    actionType,
    organizationSettings: rawInput.organizationSettings,
    userPreferences: rawInput.userPreferences,
  });

  const actionRequiresApproval =
    isApprovalRequestAction(actionType) && requiresCorrectionApproval(rawInput);

  assertActorPermissions(rawInput, {
    requiresApproval: actionRequiresApproval,
  });

  if (actionType === "refund") {
    throw new ApiHttpError(410, RETIRED_LEGACY_REFUND_MESSAGE);
  }

  if (isCorrectionAction(actionType)) {
    throw new ApiHttpError(410, RETIRED_LEGACY_CORRECTION_MESSAGE);
  }

  const input = normalizeActionInput(rawInput);

  assertReasonAndConfirmation(input, policy);

  switch (input.command.type) {
    case "resend_receipt": {
      return await executeResendReceipt(input);
    }

    case "donor_relink": {
      return await executeDonorRelink(input);
    }

    case "refund": {
      throw new ApiHttpError(410, RETIRED_LEGACY_REFUND_MESSAGE);
    }

    case "amount_correction":
    case "designation_correction":
    case "fund_correction":
    case "allocation_correction":
    case "receipt_correction":
    case "statement_correction":
    case "payment_state_correction": {
      throw new ApiHttpError(410, RETIRED_LEGACY_CORRECTION_MESSAGE);
    }

    case "approve_staged_gift": {
      throw new ApiHttpError(
        400,
        "Unsupported contribution action: approve_staged_gift",
      );
    }

    default: {
      const exhaustive: never = input.command;
      throw new ApiHttpError(
        400,
        `Unsupported contribution action: ${commandActionType({ command: exhaustive })}`,
      );
    }
  }
}
