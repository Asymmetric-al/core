import { ApiHttpError } from "../../../shared/http-errors";
import { isRecord } from "../../../shared/json-coerce";
import {
  appendAuditEvent,
  assertCanExecuteDirectly,
  auditInput,
  commandActionType,
  commandPayload,
  correctionIdempotencyKey,
  correctionInput,
  correctionRequestIdempotencyKey,
  createCorrectionRecord,
  createPendingCorrectionRequest,
  loadCanonicalContribution,
  normalizedToken,
  requireDependency,
  requiresCorrectionApproval,
  sendCorrectionNotification,
} from "../action-runtime";
import { withCommandPayload } from "../command";
import { directContributionCapabilityForAction } from "../permissions";

import type {
  ContributionActionResult,
  ExecuteContributionActionInput,
} from "../types";

export async function executeCorrection<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): Promise<ContributionActionResult<TContribution>> {
  const actionType = commandActionType(input);

  if (!input.reason?.trim()) {
    throw new ApiHttpError(400, `A reason is required for ${actionType}.`);
  }

  const payload = commandPayload(input);

  if (requiresCorrectionApproval(input)) {
    const { receiptDelivery, ...sanitizedPayload } = payload;

    const legacyIdempotencyKey =
      !normalizedToken(input.idempotencyKey) && receiptDelivery !== undefined
        ? correctionRequestIdempotencyKey(input, {
            receiptDeliveryProposal: isRecord(receiptDelivery)
              ? receiptDelivery
              : null,
          })
        : undefined;

    return await createPendingCorrectionRequest(
      {
        ...input,
        command: withCommandPayload(input.command, sanitizedPayload),
      },
      {
        receiptDeliveryProposal: null,
        ...(legacyIdempotencyKey ? { legacyIdempotencyKey } : {}),
      },
    );
  }

  assertCanExecuteDirectly(
    input,
    directContributionCapabilityForAction(actionType),
  );

  const applyCorrection = requireDependency(
    input.dependencies,
    "applyCorrection",
  );

  const idempotencyKey = correctionIdempotencyKey(input);

  const correction = await applyCorrection({
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    actionType,
    payload,
    reason: input.reason,
    actorProfileId: input.actorProfileId,
    sourceSurface: input.sourceSurface,
    actorCapabilities: input.actorCapabilities,
    expectedRevision: input.expectedRevision ?? null,
    idempotencyKey,
    ...(input.correctionRequestApproval
      ? { correctionRequestApproval: input.correctionRequestApproval }
      : {}),
  });

  if (correction.idempotentReplay) {
    const auditEventId = await appendAuditEvent(
      input,
      auditInput(input, {
        beforeSummary: correction.before ?? null,
        afterSummary: correction.after ?? null,
        downstreamEffects: {
          idempotentReplay: true,
          receiptOutcome: correction.receiptOutcome?.status ?? "not_required",
          receiptSnapshotId: correction.receiptOutcome?.snapshotId ?? null,
        },
      }),
    );

    return {
      canonicalContribution: await loadCanonicalContribution(input),
      auditEventId,
      correctionId: null,
      adjustmentId: correction.adjustmentId ?? null,
      idempotentReplay: true,
      decisionRecorded: correction.decisionRecorded === true,
      receiptOutcome: correction.receiptOutcome ?? null,
      taskIds: [],
    };
  }

  const correctionId = await createCorrectionRecord(
    input,
    correctionInput(input, {
      beforeSummary: correction.before ?? null,
      afterSummary: correction.after ?? null,
      status: correction.status ?? "applied",
    }),
  );

  const auditEventId = await appendAuditEvent(
    input,
    auditInput(input, {
      beforeSummary: correction.before ?? null,
      afterSummary: correction.after ?? null,
      correctionId,
      downstreamEffects: {
        receiptOutcome: correction.receiptOutcome?.status ?? "not_required",
        receiptAffectedFields: correction.receiptOutcome?.affectedFields ?? [],
        receiptSnapshotId: correction.receiptOutcome?.snapshotId ?? null,
        receiptDeliveryRequested: correction.receiptOutcome?.requested ?? null,
        receiptDeliveryConfirmed: correction.receiptOutcome?.confirmed ?? null,
      },
    }),
  );

  const notification = await sendCorrectionNotification(input, {
    auditEventId,
    correctionId,
    beforeSummary: correction.before ?? null,
    afterSummary: correction.after ?? null,
  });

  return {
    canonicalContribution: await loadCanonicalContribution(input),
    auditEventId,
    correctionId,
    adjustmentId: correction.adjustmentId ?? null,
    decisionRecorded: correction.decisionRecorded === true,
    receiptOutcome: correction.receiptOutcome ?? null,
    approvalStatus: "applied",
    notification,
    taskIds: notification.taskIds ?? [],
  };
}
