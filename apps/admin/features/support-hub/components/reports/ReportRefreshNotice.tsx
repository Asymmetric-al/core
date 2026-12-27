"use client";

import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";

import type { useReportStatus } from "../../lib/report-status";

export function ReportRefreshNotice({
  isStale,
  isRetrying,
  retry,
}: Pick<
  ReturnType<typeof useReportStatus>,
  "isStale" | "isRetrying" | "retry"
>) {
  if (!isStale) {
    return null;
  }

  return (
    <DataGridRefreshNotice
      className="px-0"
      error={{
        title: "Couldn’t refresh this report",
        message: "These are the last loaded figures. They may be out of date.",
        onRetry: retry,
        retryLabel: isRetrying ? "Trying again…" : "Retry",
      }}
    />
  );
}
