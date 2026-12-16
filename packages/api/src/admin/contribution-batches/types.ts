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

/** Browser-safe shape returned by the contribution batch route. */
export interface ContributionBatchApiResponse {
  batch: {
    replayed?: boolean;
    id?: string | null;
    status: ContributionBatchStatus;
    executionMode?: ContributionBatchExecutionMode;
    summary: ContributionBatchSummary;
  };
}
