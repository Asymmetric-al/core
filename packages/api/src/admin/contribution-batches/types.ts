import { z } from "zod";

import type {
  ContributionActionType,
  ContributionSourceSurface,
} from "../contribution-operations/types";

export const batchPayloadSchema = z.record(z.string(), z.unknown());

export type ContributionBatchPayload = z.infer<typeof batchPayloadSchema>;

export type ContributionBatchRiskLevel = "low" | "high";

export type ContributionBatchExecutionMode = "immediate" | "background";

export type ContributionBatchStatus =
  | "running"
  | "complete"
  | "complete_with_issues"
  | "failed"
  | "cancelled";

export interface ContributionBatchSummary {
  processed: number;
  succeeded: number;
  skipped: number;
  failed: number;
  followUpTasksCreated: number;
}

export interface ContributionBatchNextAction {
  method: "POST";
  href: string;
}

/** Browser-safe shape returned by contribution batch create/process routes. */
export interface ContributionBatchApiResponse {
  batch: {
    id?: string | null;
    status: ContributionBatchStatus;
    executionMode?: ContributionBatchExecutionMode;
    summary: ContributionBatchSummary;
  };
  nextAction?: ContributionBatchNextAction | null;
}

export type ContributionBatchItemStatus = "succeeded" | "skipped" | "failed";

export interface ContributionBatchRecord {
  batchItemId?: string;
  id: string;
  stagedGiftId: string | null;
  receiptStatus?: string | null;
  payload?: ContributionBatchPayload;
}

export interface ContributionBatchAffectedRecord {
  batchItemId?: string;
  contributionId: string;
  stagedGiftId: string | null;
  proposedAction: ContributionActionType;
  payload?: ContributionBatchPayload;
}

export interface ContributionBatchSkippedRecord {
  batchItemId?: string;
  contributionId: string;
  reason: string;
}

export interface ContributionBatchItemResult {
  batchItemId?: string;
  contributionId?: string;
  donorName?: string;
  donorEmail?: string;
  amount?: number;
  currency?: string;
  action?: ContributionActionType;
  status: ContributionBatchItemStatus;
  skipReason?: string | null;
  failureReason?: string | null;
  auditEventId?: string | null;
  taskId?: string | null;
  timestamp?: string;
}

export interface ProcessContributionBatchInput {
  tenantId: string;
  actorProfileId: string | null;
  actionType: ContributionActionType;
  sourceSurface: ContributionSourceSurface;
  records: ContributionBatchRecord[];
  reason?: string | null;
  confirmationToken?: string | null;
  actorPermissions?: "finance:manage_contributions"[];
  actorCapabilities?: string[];
  executeContributionAction: (input: {
    tenantId: string;
    actorProfileId: string | null;
    actorCapabilities?: string[];
    sourceSurface: ContributionSourceSurface;
    contributionId: string;
    stagedGiftId?: string | null;
    actionType: ContributionActionType;
    reason?: string | null;
    confirmationToken?: string | null;
    actorPermissions?: "finance:manage_contributions"[];
    payload: ContributionBatchPayload;
  }) => Promise<{ auditEventId?: string | null; taskIds?: string[] }>;
  createFollowUpTask?: (input: {
    tenantId: string;
    actorProfileId: string | null;
    contributionId: string;
    actionType: ContributionActionType;
    reason: string;
  }) => Promise<string>;
}
