"use client";

import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { useSupportReport } from "../../../hooks/use-support-reports";
import { useSupportReportRouteState } from "../../../lib/report-state";
import { useReportStatus } from "../../../lib/report-status";
import { ConversationWindowNotice } from "../../alerts/ConversationWindowNotice";
import { ReportBarChart } from "../ReportBarChart";
import { ReportExportMenu } from "../ReportExportMenu";
import { ReportFilters } from "../ReportFilters";
import { ReportLoadError } from "../ReportLoadError";
import { ReportRefreshNotice } from "../ReportRefreshNotice";
import { ReportTable } from "../ReportTable";

import type { SupportReportSeries } from "../../../types";

function teamDescription({ buckets }: SupportReportSeries) {
  const count = buckets.filter((bucket) => bucket.key !== "none").length;

  if (count === 0) {
    return buckets.length > 0
      ? "No conversations in this range are assigned to a team."
      : undefined;
  }

  return count === 1
    ? "1 team has conversations that started in this range."
    : `${count.toLocaleString("en-US")} teams have conversations that started in this range.`;
}

export function TeamsReport() {
  const { request } = useSupportReportRouteState();
  const report = useSupportReport(request("team-mix"));
  const series = report.data;
  const { rootRef, ...reportStatus } = useReportStatus([report]);

  if (reportStatus.isError || reportStatus.isLoading) {
    return (
      <div ref={rootRef} className="flex flex-col gap-6">
        <ReportFilters
          kinds={["all", "inbox", "agent", "label"]}
          hideGroupBy
          hideBusinessHours
          trailing={
            <ReportExportMenu
              items={[{ label: "Conversations per team", series }]}
              disabled
              disabledReason={
                reportStatus.isError
                  ? "The report couldn’t load."
                  : "The report is still loading."
              }
            />
          }
        />
        {reportStatus.isError ? (
          <ReportLoadError
            onRetry={reportStatus.retry}
            isRetrying={reportStatus.isRetrying}
            failedRetries={reportStatus.failedRetries}
          />
        ) : (
          <div role="status" aria-label="Loading report">
            <Skeleton className="h-64 w-full" />
            <span className="sr-only">Loading report…</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-6">
      {/* Team counts are conversations created in the window, per team: no
          periods to group, no message times to clip to business hours. */}
      <ReportFilters
        kinds={["all", "inbox", "agent", "label"]}
        hideGroupBy
        hideBusinessHours
        trailing={
          <ReportExportMenu
            items={[{ label: "Conversations per team", series }]}
          />
        }
      />
      <ReportRefreshNotice {...reportStatus} />
      <ConversationWindowNotice
        surface="report"
        truncatedAt={report.truncatedAt}
      />
      <ReportBarChart
        series={series}
        title="Conversations per team"
        description={teamDescription(series)}
      />
      <ReportTable
        series={series}
        caption="Conversations per team"
        columns={["Team", "Conversations"]}
      />
    </div>
  );
}
