"use client";

import * as React from "react";

import { useSupportReport } from "../../../hooks/use-support-reports";
import { formatSupportDuration } from "../../../lib/format-duration";
import { useSupportReportRouteState } from "../../../lib/report-state";
import { useReportStatus } from "../../../lib/report-status";
import { ConversationWindowNotice } from "../../alerts/ConversationWindowNotice";
import { ReportBarChart } from "../ReportBarChart";
import { ReportExportMenu } from "../ReportExportMenu";
import { ReportFilters } from "../ReportFilters";
import { ReportLineChart } from "../ReportLineChart";
import { ReportLoadError } from "../ReportLoadError";
import { ReportRefreshNotice } from "../ReportRefreshNotice";
import { ReportSummaryCards, ReportSummaryRow } from "../ReportSummaryCards";
import { ReportTable } from "../ReportTable";
import { ReportTrendLoading } from "../ReportTrendLoading";
import type { SupportReportGroupBy } from "../../../types";

function reportedDuration(count: number, minutes: number): string {
  if (!count) {
    return "—";
  }

  return Math.round(minutes) === 0 ? "<1 min" : formatSupportDuration(minutes);
}

type Report = ReturnType<typeof useSupportReport>;

export function OverviewReportView({
  groupBy,
  volume,
  openCount,
  firstResponse,
  resolution,
  customerWaiting,
  ExportMenu = ReportExportMenu,
  BarChart = ReportBarChart,
}: {
  groupBy: SupportReportGroupBy;
  volume: Report;
  openCount: Report;
  firstResponse: Report;
  resolution: Report;
  customerWaiting: Report;
  ExportMenu?: React.ComponentType<
    React.ComponentProps<typeof ReportExportMenu>
  >;
  BarChart?: React.ComponentType<React.ComponentProps<typeof ReportBarChart>>;
}) {
  // The "Open or pending" card's detail line splits its total.
  const activeSplit = React.useMemo(() => {
    const count = (key: string) =>
      openCount.data.buckets.find((bucket) => bucket.key === key)?.value ?? 0;

    return `${count("open").toLocaleString("en-US")} open · ${count("pending").toLocaleString("en-US")} pending`;
  }, [openCount.data.buckets]);

  const responded =
    firstResponse.data.buckets.find((bucket) => bucket.key === "responded")
      ?.value ?? 0;

  const resolved =
    resolution.data.buckets.find((bucket) => bucket.key === "resolved")
      ?.value ?? 0;

  const sample = (count: number) =>
    `Average of ${count} conversation${count === 1 ? "" : "s"} started in this range`;

  const cards = [
    {
      label: "Created",
      value: volume.data.total,
      helper: "Conversations started in range",
    },
    {
      label: "First reply",
      value: reportedDuration(responded, firstResponse.data.total),
      helper: responded ? sample(responded) : "No replies in this range",
    },
    {
      label: "Resolution",
      value: reportedDuration(resolved, resolution.data.total),
      helper: resolved ? sample(resolved) : "None resolved in this range",
    },
  ];

  const currentCards = [
    {
      label: "Open or pending",
      value: openCount.data.total,
      helper: activeSplit,
    },
  ];

  const waitingCount =
    customerWaiting.data.buckets.find(
      (bucket) => bucket.key === "conversations-waiting",
    )?.value ?? 0;

  // The aggregation names wait rows "Average wait (min)"; the table shows
  // them as durations (h, d), so the unit leaves the name.
  const waiting = React.useMemo(
    () => ({
      ...customerWaiting.data,
      buckets: customerWaiting.data.buckets.map((bucket) => ({
        ...bucket,
        label: bucket.label.replace(/\s*\(min\)$/, ""),
      })),
    }),
    [customerWaiting.data],
  );

  const waitUnit = waiting.total < 60 ? "Minutes" : "Hours";

  const waitTimes = React.useMemo(
    () => ({
      ...waiting,
      buckets: waiting.buckets
        .filter((bucket) => bucket.key !== "conversations-waiting")
        .map((bucket) => ({
          ...bucket,
          value:
            waitUnit === "Minutes"
              ? Math.round(bucket.value)
              : Math.round((bucket.value / 60) * 10) / 10,
        })),
    }),
    [waiting, waitUnit],
  );

  const exports = [
    { label: "Conversations created", series: volume.data },
    { label: "Open or pending", series: openCount.data },
    { label: "First reply", series: firstResponse.data },
    { label: "Resolution", series: resolution.data },
    {
      label: "Customer waiting (avg. minutes, count)",
      series: customerWaiting.data,
    },
  ];

  const { rootRef, ...reportStatus } = useReportStatus([
    volume,
    openCount,
    firstResponse,
    resolution,
    customerWaiting,
  ]);

  const summary = (
    <ReportSummaryRow>
      <ReportSummaryCards
        cards={cards}
        label="Support summary"
        isLoading={reportStatus.isLoading}
        heading="In this range"
      />
      <ReportSummaryCards
        cards={currentCards}
        label="Current support summary"
        isLoading={reportStatus.isLoading}
        heading="Right now"
      />
    </ReportSummaryRow>
  );

  if (reportStatus.isError || reportStatus.isLoading) {
    return (
      <div ref={rootRef} className="flex flex-col gap-6">
        <ReportFilters
          hideBusinessHours
          trailing={
            <ExportMenu
              items={exports}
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
          <ReportTrendLoading report="overview">{summary}</ReportTrendLoading>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-6">
      <ReportFilters
        hideBusinessHours
        trailing={<ExportMenu items={exports} />}
      />
      <ReportRefreshNotice {...reportStatus} />
      <ConversationWindowNotice
        surface="report"
        truncatedAt={volume.truncatedAt}
      />
      {summary}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ReportLineChart
          series={volume.data}
          title="Conversations created"
          description="New donor conversations by period."
        />
        {/* The count and the two wait times have different units, so the
            chart plots only the wait times and the count leads its text. */}
        <BarChart
          series={waitTimes}
          title="Customer waiting"
          description={
            waitingCount
              ? `${waitingCount.toLocaleString("en-US")} conversation${waitingCount === 1 ? "" : "s"} awaiting a reply. Wait times in ${waitUnit.toLowerCase()}.`
              : undefined
          }
          valueLabel={waitUnit}
          emptyMessage={
            waitingCount
              ? "Average and longest waits are both under 1 minute."
              : "No conversations are waiting for a reply."
          }
          note={`Bars round to the nearest ${waitUnit === "Minutes" ? "minute" : "tenth of an hour"}. The table uses minutes, hours or days. Exports group by ${groupBy} of the last customer message. “value” is the average wait in minutes and “secondary” counts conversations.`}
        />
      </div>

      {/* Top-aligned: the three-row waiting table keeps its own height
          beside a month of days. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <ReportTable
          series={volume.data}
          caption="Conversations created"
          columns={["Period", "Conversations"]}
          periodUnit={groupBy}
        />
        <ReportTable
          series={waiting}
          caption="Customer waiting"
          columns={["Measure", "Value"]}
          formatValue={(bucket) =>
            bucket.key === "conversations-waiting"
              ? bucket.value.toLocaleString("en-US")
              : reportedDuration(waitingCount, bucket.value)
          }
        />
      </div>
    </div>
  );
}

export function OverviewReport() {
  const { request, state } = useSupportReportRouteState();
  const volume = useSupportReport(request("volume"));
  const openCount = useSupportReport(request("open-count"));
  const firstResponse = useSupportReport(request("first-response"));
  const resolution = useSupportReport(request("resolution"));
  const customerWaiting = useSupportReport(request("customer-waiting"));

  return (
    <OverviewReportView
      groupBy={state.groupBy}
      volume={volume}
      openCount={openCount}
      firstResponse={firstResponse}
      resolution={resolution}
      customerWaiting={customerWaiting}
    />
  );
}
