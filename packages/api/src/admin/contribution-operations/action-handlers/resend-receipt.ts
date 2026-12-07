import { ApiHttpError } from "../../../shared/http-errors";
import {
  appendAuditEvent,
  assertExpectedRevisionMatches,
  assertStagedGiftBelongsToContribution,
  auditInput,
  loadCanonicalContribution,
  requireDependency,
  requireNonEmptyString,
} from "../action-runtime";
import { UNPOSTED_LINE_BASED_RECEIPT_REASON } from "../catalog";

import type {
  ContributionActionResult,
  ExecuteContributionActionInput,
} from "../types";

const NOTHING_SENT: Readonly<Record<string, string>> = {
  unknown:
    "The earlier send of this receipt ended without an answer from the provider, so whether it reached the donor is not known. This action sent nothing; check the email send log for this gift.",
  in_progress:
    "This receipt is being sent now, so this action sent nothing. Reload to see whether it went out.",
  bounced:
    "This receipt bounced or was reported as spam, so this action sent nothing. Check the email send log for this gift.",
};

export async function executeResendReceipt<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): Promise<ContributionActionResult<TContribution>> {
  if (input.command.type !== "resend_receipt") {
    throw new ApiHttpError(
      400,
      "Unsupported contribution action: resend_receipt",
    );
  }
  const stagedGiftId =
    input.stagedGiftId ??
    requireNonEmptyString(input.command.stagedGiftId, "stagedGiftId");
  const canonicalContribution = await assertStagedGiftBelongsToContribution(
    input,
    stagedGiftId,
  );
  assertExpectedRevisionMatches(input, canonicalContribution);
  if (canonicalContribution && typeof canonicalContribution === "object") {
    const record = canonicalContribution as {
      isLineBasedGift?: boolean;
      stagedGift?: { status?: string | null } | null;
    };
    if (
      record.isLineBasedGift === true &&
      record.stagedGift?.status !== "posted" &&
      record.stagedGift?.status !== "refunded"
    ) {
      throw new ApiHttpError(409, UNPOSTED_LINE_BASED_RECEIPT_REASON);
    }
  }
  if (input.command.currentReceipt) {
    const receiptOutcome = await requireDependency(
      input.dependencies,
      "deliverCurrentReceipt",
    )({
      ...input.command.currentReceipt,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      stagedGiftId,
      resendOf: input.command.resendOf,
      actorCapabilities: input.actorCapabilities ?? [],
    });
    const auditEventId = await appendAuditEvent(
      input,
      auditInput(input, {
        stagedGiftId,
        downstreamEffects: {
          receiptStatus: receiptOutcome.status,
          snapshotId: receiptOutcome.snapshotId,
          reviewedDeliveryId: input.command.resendOf ?? null,
        },
      }),
    );
    return {
      canonicalContribution: await loadCanonicalContribution(input),
      auditEventId,
      taskIds: [],
      receiptOutcome,
    };
  }
  const sendReceipt = requireDependency(input.dependencies, "sendReceipt");
  const receipt = await sendReceipt({
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    stagedGiftId,
    ...(input.command.resendOf ? { resendOf: input.command.resendOf } : {}),
  });
  const nothingSent = NOTHING_SENT[receipt.status];
  if (nothingSent) {
    throw new ApiHttpError(409, nothingSent);
  }
  const providerOutcome = {
    provider: "resend" as const,
    status: receipt.status,
    referenceId: receipt.sendLogId ?? null,
  };
  const auditEventId = await appendAuditEvent(
    input,
    auditInput(input, {
      stagedGiftId,
      providerOutcome,
      downstreamEffects: {
        receiptStatus: receipt.status,
      },
    }),
  );

  return {
    canonicalContribution: await loadCanonicalContribution(input),
    auditEventId,
    taskIds: [],
    providerOutcome,
  };
}
