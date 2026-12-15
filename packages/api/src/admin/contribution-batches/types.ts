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

/** Browser-safe shape returned by the contribution batch route. */
export interface ContributionBatchApiResponse {
  batch: {
    id?: string | null;
    status: ContributionBatchStatus;
    executionMode?: ContributionBatchExecutionMode;
    summary: ContributionBatchSummary;
  };
  nextAction?: ContributionBatchNextAction | null;
}
