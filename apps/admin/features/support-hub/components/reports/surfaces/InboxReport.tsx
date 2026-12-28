"use client";

import * as React from "react";

import { useSupportReport } from "../../../hooks/use-support-reports";
import { useSupportReportRouteState } from "../../../lib/report-state";
import { useReportStatus } from "../../../lib/report-status";
import { ConversationWindowNotice } from "../../alerts/ConversationWindowNotice";
import { ReportExportMenu } from "../ReportExportMenu";
import { ReportFilters } from "../ReportFilters";
import { ReportLineChart } from "../ReportLineChart";
import { ReportLoadError } from "../ReportLoadError";
import { ReportRefreshNotice } from "../ReportRefreshNotice";
import { ReportSummaryCards, ReportSummaryRow } from "../ReportSummaryCards";
import { ReportTable } from "../ReportTable";
import { ReportTrendLoading } from "../ReportTrendLoading";

const inboxScope = { lockScopeKind: "inbox" } as const;

export function InboxReport() {
  const { request, state } = useSupportReportRouteState();
  const received = useSupportReport(request("messages-received"), inboxScope);
  const sent = useSupportReport(request("messages-sent"), inboxScope);
  const resolved = useSupportReport(request("resolution-count"), inboxScope);
  const snoozed = useSupportReport(request("snoozed-count"), inboxScope);

  const cards = React.useMemo(
    () => [
      {
        label: "Messages received",
        value: received.data.total,
        helper: "Inbound emails in range",
      },
      {
        label: "Messages sent",
        value: sent.data.total,
        helper: "Outbound replies in range",
      },
      {
        label: "Resolved",
        value: resolved.data.total,
        helper: "Conversations resolved in range",
      },
      {
        label: "Snoozed",
        value: snoozed.data.total,
        helper: "Snoozed now, including ready to wake",
      },
    ],
    [
      received.data.total,
      resolved.data.total,
      sent.data.total,
      snoozed.data.total,
    ],
  );

  const exports = [
    { label: "Messages received", series: received.data },
    { label: "Messages sent", series: sent.data },
    { label: "Conversations resolved", series: resolved.data },
    { label: "Snoozed", series: snoozed.data },
  ];

  const { rootRef, ...reportStatus } = useReportStatus([
    received,
    sent,
    resolved,
    snoozed,
  ]);

  const summary = (
    <ReportSummaryRow>
      <ReportSummaryCards
        cards={cards.slice(0, 3)}
        label="Inbox summary"
        isLoading={reportStatus.isLoading}
        heading="In this range"
      />
      <ReportSummaryCards
        cards={cards.slice(3)}
        label="Current inbox summary"
        isLoading={reportStatus.isLoading}
        heading="Right now"
      />
    </ReportSummaryRow>
  );

  if (reportStatus.isError || reportStatus.isLoading) {
    return (
      <div ref={rootRef} className="flex flex-col gap-6">
        <ReportFilters
          {...inboxScope}
          trailing={
            <ReportExportMenu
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
          <ReportTrendLoading report="inbox">{summary}</ReportTrendLoading>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-6">
      <ReportFilters
        {...inboxScope}
        trailing={<ReportExportMenu items={exports} />}
      />
      <ReportRefreshNotice {...reportStatus} />
      <ConversationWindowNotice
        surface="report"
        truncatedAt={received.truncatedAt}
      />
      {summary}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ReportLineChart
          series={received.data}
          title="Messages received"
          description={`Incoming emails by ${state.groupBy}.`}
        />
        <ReportLineChart
          series={sent.data}
          title="Messages sent"
          description={`Outgoing emails by ${state.groupBy}.`}
        />
      </div>
      <ReportLineChart
        series={resolved.data}
        title="Conversations resolved"
        description={`By ${state.groupBy} of resolution.`}
      />
      <ReportTable
        series={resolved.data}
        caption="Conversations resolved"
        columns={["Period", "Resolved"]}
        periodUnit={state.groupBy}
      />
    </div>
  );
}
