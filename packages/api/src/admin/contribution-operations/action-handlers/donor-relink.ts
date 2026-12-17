import { isObjectValue } from "../../../shared/json-coerce";
import { ApiHttpError } from "../../../shared/http-errors";
import {
  appendAuditEvent,
  assertCanExecuteDirectly,
  assertExpectedRevisionMatches,
  auditInput,
  correctionInput,
  createCorrectionRecord,
  loadCanonicalContribution,
  providerIdempotencyKey,
  requireDependency,
  requireNonEmptyString,
} from "../action-runtime";
import { directContributionCapabilityForAction } from "../permissions";

import type {
  ContributionActionResult,
  ExecuteContributionActionInput,
} from "../types";

export async function executeDonorRelink<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): Promise<ContributionActionResult<TContribution>> {
  if (input.command.type !== "donor_relink") {
    throw new ApiHttpError(
      400,
      "Unsupported contribution action: donor_relink",
    );
  }

  const donorId = requireNonEmptyString(input.command.donorId, "donorId");

  assertCanExecuteDirectly(
    input,
    directContributionCapabilityForAction("donor_relink"),
  );

  if (input.expectedRevision) {
    const canonicalContribution = await loadCanonicalContribution(input);

    if (
      isObjectValue(canonicalContribution) &&
      "revision" in canonicalContribution
    ) {
      assertExpectedRevisionMatches(input, canonicalContribution);
    }
  }

  const relinkDonor = requireDependency(input.dependencies, "relinkDonor");

  const relink = await relinkDonor({
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    donorId,
    ...(input.stagedGiftId !== undefined && {
      stagedGiftId: input.stagedGiftId,
    }),
    expectedRevision: input.expectedRevision ?? null,
    ...(input.expectedStagedGiftUpdatedAt !== undefined && {
      expectedStagedGiftUpdatedAt: input.expectedStagedGiftUpdatedAt,
    }),
    idempotencyKey: providerIdempotencyKey(input),
    reason: input.reason ?? null,
  });

  const correctionId = await createCorrectionRecord(
    input,
    correctionInput(input, {
      correctionType: "donor_relink",
      beforeSummary: relink.before ?? null,
      afterSummary: relink.after ?? { donorId },
    }),
  );

  const auditEventId = await appendAuditEvent(
    input,
    auditInput(input, {
      correctionId,
      beforeSummary: relink.before ?? null,
      afterSummary: relink.after ?? { donorId },
    }),
  );

  return {
    canonicalContribution: await loadCanonicalContribution(input),
    auditEventId,
    correctionId,
    taskIds: [],
  };
}
