import { ApiHttpError } from "../../../shared/http-errors";
import {
  appendAuditEvent,
  assertCanExecuteDirectly,
  auditInput,
  correctionInput,
  createCorrectionRecord,
  createPendingCorrectionRequest,
  loadCanonicalContribution,
  normalizedToken,
  providerIdempotencyKey,
  requireDependency,
  requirePositiveSafeInteger,
  requiresCorrectionApproval,
  sanitizeProviderOutcome,
  sendCorrectionNotification,
} from "../action-runtime";
import { directContributionCapabilityForAction } from "../permissions";
import { correctionStatusForProviderOutcome } from "../types";
import type {
  ContributionActionResult,
  ExecuteContributionActionInput,
} from "../types";

export async function executeRefund<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): Promise<ContributionActionResult<TContribution>> {
  if (input.command.type !== "refund") {
    throw new ApiHttpError(400, "Unsupported contribution action: refund");
  }

  const amount = requirePositiveSafeInteger(input.command.amount, "amount");

  if (requiresCorrectionApproval(input)) {
    return await createPendingCorrectionRequest(input);
  }

  assertCanExecuteDirectly(
    input,
    directContributionCapabilityForAction("refund"),
  );

  const refund = requireDependency(input.dependencies, "refundContribution");

  const rawOutcome = await refund({
    recordContext: {
      actorProfileId: input.actorProfileId,
      sourceSurface: input.sourceSurface,
      stagedGiftId: input.stagedGiftId ?? null,
    },
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    amount,
    reason: input.reason ?? "",
    confirmationToken:
      normalizedToken(input.confirmationToken) ??
      normalizedToken(input.approvedRequestId) ??
      "",
    expectedRevision: input.expectedRevision ?? null,
    idempotencyKey: providerIdempotencyKey(input),
    ...(input.correctionRequestApproval
      ? { correctionRequestApproval: input.correctionRequestApproval }
      : {}),
  });

  const providerOutcome = sanitizeProviderOutcome(rawOutcome);
  const decisionRecorded = rawOutcome.decisionRecorded === true;
  const record = rawOutcome.executionRecord;

  if (record && !record.createdByHolder) {
    return {
      canonicalContribution: await loadCanonicalContribution(input),
      correctionId: record.correctionId,
      auditEventId: record.auditEventId,
      providerOutcome,
      decisionRecorded,
      idempotentReplay: true,
      taskIds: [],
    };
  }

  const pendingReferenceId =
    providerOutcome.status === "pending" ||
    providerOutcome.status === "requires_action"
      ? normalizedToken(providerOutcome.referenceId)
      : null;

  if (providerOutcome.status === "pending" && !pendingReferenceId) {
    throw new ApiHttpError(
      502,
      "Pending refund outcome returned no reference.",
    );
  }

  const correctionId =
    record?.correctionId ??
    (await createCorrectionRecord(
      input,
      correctionInput(input, {
        correctionType: "refund",
        status: correctionStatusForProviderOutcome(providerOutcome.status),
        providerOutcome,
        afterSummary: { refundAmount: amount },
      }),
    ));

  if (pendingReferenceId) {
    const linkAndReconcilePendingRefundAttempt = requireDependency(
      input.dependencies,
      "linkAndReconcilePendingRefundAttempt",
    );

    await linkAndReconcilePendingRefundAttempt({
      tenantId: input.tenantId,
      providerReferenceId: pendingReferenceId,
      correctionId,
    });
  }

  const auditEventId =
    record?.auditEventId ??
    (await appendAuditEvent(
      input,
      auditInput(input, {
        correctionId,
        providerOutcome,
        afterSummary: { refundAmount: amount },
      }),
    ));

  const notification = await sendCorrectionNotification(input, {
    auditEventId,
    correctionId,
    providerOutcome,
    afterSummary: { refundAmount: amount },
  });

  return {
    canonicalContribution: await loadCanonicalContribution(input),
    auditEventId,
    correctionId,
    decisionRecorded,
    notification,
    taskIds: notification.taskIds ?? [],
    providerOutcome,
  };
}
