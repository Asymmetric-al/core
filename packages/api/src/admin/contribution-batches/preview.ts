import { getBulkContributionActionPolicy } from "./action-catalog";
import { isRecord } from "../../shared/json-coerce";

import type {
  ContributionBatchAffectedRecord,
  ContributionBatchExecutionMode,
  ContributionBatchPayload,
  ContributionBatchRecord,
  ContributionBatchSkippedRecord,
} from "./types";
import type { ContributionActionType } from "../contribution-operations/types";
import type { Json } from "@asym/database/types";

const IMMEDIATE_BATCH_LIMIT = 10;

export function asPayload(
  value: Json | ContributionBatchPayload | undefined,
): ContributionBatchPayload {
  return isRecord(value) ? value : {};
}

function getSkipReason(
  actionType: ContributionActionType,
  record: ContributionBatchRecord,
): string | null {
  if (actionType === "resend_receipt" && !record.stagedGiftId) {
    return "Missing staged gift id.";
  }

  return null;
}

export function createContributionBatchPreview(input: {
  actionType: ContributionActionType;
  records: ContributionBatchRecord[];
}) {
  const affectedRecords: ContributionBatchAffectedRecord[] = [];
  const skippedRecords: ContributionBatchSkippedRecord[] = [];

  for (const record of input.records) {
    const skipReason = getSkipReason(input.actionType, record);

    if (skipReason) {
      skippedRecords.push({
        batchItemId: record.batchItemId,
        contributionId: record.id,
        reason: skipReason,
      });
      continue;
    }

    affectedRecords.push({
      batchItemId: record.batchItemId,
      contributionId: record.id,
      stagedGiftId: record.stagedGiftId,
      proposedAction: input.actionType,
      payload: asPayload(record.payload),
    });
  }

  return {
    actionType: input.actionType,
    affectedRecords,
    skippedRecords,
    totalCount: input.records.length,
  };
}

export function chooseContributionBatchExecutionMode(input: {
  actionType: ContributionActionType;
  selectedCount: number;
}): ContributionBatchExecutionMode {
  const policy = getBulkContributionActionPolicy(input.actionType);

  if (
    policy.backgroundRequired ||
    input.selectedCount > IMMEDIATE_BATCH_LIMIT
  ) {
    return "background";
  }

  return "immediate";
}
