"use client";

import {
  crmReportExportHref,
  crmReportPeriodRange,
  useAdminCrmReport,
} from "@asym/database/hooks";
import type {
  CrmReportGroup,
  CrmReportPeriodKey,
  CrmReportSelection,
} from "@asym/database/hooks";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import {
  focusIsLost,
  focusOn,
  pageHeading,
  useFocusHandoff,
  useOwnApiDownload,
} from "@asym/ui/hooks";
import { AlertTriangle, ArrowDown, RotateCw } from "lucide-react";
import { parseAsStringEnum, useQueryStates } from "nuqs";
import type { inferParserType } from "nuqs";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { FundsGrid } from "./funds-grid";
import { GivingSummaryDialog } from "./giving-summary-dialog";
import {
  buildGivingSummaryText,
  readReportCompleteness,
  reportCurrency,
  reportCurrencyNotice,
  deriveReportKpis,
  deriveGivingByFund,
  deriveDonorsByFund,
  deriveFundRows,
  describeChartCoverage,
  describeIncompleteReport,
  describeReportPeriod,
  describeRowsShown,
  reportGroupLabels,
} from "./report-model";
import { ReportsCharts } from "./reports-charts";
import { formatQueryErrorMessage, runDetached } from "../_lib/route-guards";

import type { LoadedReport, ReportKpi } from "./report-model";

import { REPORTS_PAGE_META } from "../../../components/table-page-meta";
import { OrganizationFundShortcuts } from "@/features/mission-control/components/organization-fund-shortcuts";

const FUNDS_HEADING_ID = "report-funds";

const PERIOD_KEYS: readonly CrmReportPeriodKey[] = [
  "all",
  "year",
  "12m",
  "90d",
  "30d",
];

const PERIOD_LABELS: Record<CrmReportPeriodKey, string> = {
  all: "All time",
  year: "This year",
  "12m": "Last 12 months",
  "90d": "Last 90 days",
  "30d": "Last 30 days",
};

const TOO_MUCH_GIVING =
  "This period holds too much giving to add up at once. Choose a shorter period.";

const GROUPS = ["funds", "missionaries", "donors"] as const;

const REMOVED_REPORT = "sync-failures";

const FUNDS_SHOWN = ["all", "organization"] as const;

type FundsShown = (typeof FUNDS_SHOWN)[number];

/**
 * Grouping and period live in the URL, so reloading or sharing the page
 * keeps the selection. Unknown values fall back to the default report, and
 * the defaults leave the URL clean.
 */
const reportSearchParams = {
  group: parseAsStringEnum<CrmReportGroup | typeof REMOVED_REPORT>([
    ...GROUPS,
    REMOVED_REPORT,
  ]).withDefault("funds"),
  period: parseAsStringEnum<CrmReportPeriodKey>([...PERIOD_KEYS]).withDefault(
    "all",
  ),
  funds: parseAsStringEnum<FundsShown>([...FUNDS_SHOWN]).withDefault("all"),
};

/**
 * Whether the report's totals cover every gift in the period. A response
 * without the field must not take the page down; its totals are shown, but
 * not as a complete picture.
 */
function reportCompleteness(
  report: LoadedReport | null,
): "complete" | "capped" | "unknown" | null {
  if (!report) {
    return null;
  }

  const complete = readReportCompleteness(report)?.complete;

  if (complete === true) {
    return "complete";
  }

  return complete === false ? "capped" : "unknown";
}

function ReportsErrorAlert({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden="true" className="size-4" />
      <AlertTitle>Could not load reports</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        {onRetry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            Retry
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function KpiSkeletonRow() {
  return (
    <MetricGrid label="Loading giving summary" layout="auto-fit" busy>
      {[0, 1, 2, 3].map((index) => (
        <Skeleton key={index} className="h-24 rounded-xl" />
      ))}
    </MetricGrid>
  );
}

function KpiRow({
  kpis,
  unavailable,
}: {
  kpis: ReportKpi[];
  unavailable: boolean;
}) {
  return (
    <MetricGrid label="Giving summary" layout="auto-fit">
      {kpis.map((kpi) => (
        <MetricCard
          key={kpi.label}
          label={kpi.label}
          state={unavailable || kpi.unavailableReason ? "unavailable" : "ready"}
          unavailableReason={
            unavailable
              ? "Could not load this figure."
              : (kpi.unavailableReason ?? "Could not load this figure.")
          }
          value={kpi.value}
          detail={kpi.context}
        />
      ))}
    </MetricGrid>
  );
}

export function ReportsPageView({
  errorMessage,
  hasLoadedData = true,
  isError,
  isLoading,
  onRetry,
  report,
  isUpdating = false,
  isRefreshing = false,
  refreshFailed = false,
  controls,
  notice,
  givingTrend,
  shortcuts,
}: {
  controls?: ReactNode;
  notice?: ReactNode;
  shortcuts?: ReactNode;
  /** Net giving by month: its own fixed period, read on the server. */
  givingTrend?: ReactNode;
  isUpdating?: boolean;
  isRefreshing?: boolean;
  refreshFailed?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  hasLoadedData?: boolean;
  isError: boolean;
  isLoading: boolean;
  report: LoadedReport | null;
}) {
  const exportReasonId = useId();
  // The export is an own-API call with the document's scope, not a link.
  const { download, buttonProps: exportButtonProps } = useOwnApiDownload();
  const [summaryOpen, setSummaryOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const wasSummaryOpen = useRef(false);
  const failureView = useFocusHandoff((from) => focusOn(pageHeading(from)));

  const summaryTriggerView = useFocusHandoff((from) =>
    focusOn(pageHeading(from)),
  );

  const group = reportGroupLabels(report);

  let exportReason: string | null = null;
  let summaryCopyReason: string | null = null;

  if (isError) {
    exportReason = "Load the report successfully before exporting.";
    summaryCopyReason = "Load the report successfully before copying.";
  } else if (refreshFailed) {
    exportReason = "Refresh the report before exporting.";
    summaryCopyReason = "Refresh the report before copying.";
  } else if (isUpdating || isRefreshing) {
    exportReason = "Wait for the report to finish updating.";
    summaryCopyReason = "Wait for the report to finish updating.";
  } else if (!report || isLoading) {
    exportReason = "Wait for the report to finish loading.";
    summaryCopyReason = "Wait for the report to finish loading.";
  }

  const queryError = errorMessage ?? "Could not load report data.";

  const kpis = useMemo(() => deriveReportKpis(report), [report]);
  const giving = useMemo(() => deriveGivingByFund(report), [report]);
  const donors = useMemo(() => deriveDonorsByFund(report), [report]);
  const funds = useMemo(() => deriveFundRows(report), [report]);

  const hasGiving = (report?.totals.rowCount ?? 0) > 0;

  const showEmptyState =
    hasLoadedData && !isLoading && !isError && report !== null && !hasGiving;

  const showFunds = !isLoading && !isError && hasGiving;
  const period = report ? describeReportPeriod(report) : null;
  const completeness = reportCompleteness(report);

  const summaryText = useMemo(
    () => (showFunds ? buildGivingSummaryText(report) : null),
    [report, showFunds],
  );

  if (!summaryText && summaryOpen) {
    setSummaryOpen(false);
  }

  const showSummaryDialog =
    summaryText !== null && (exportReason === null || summaryOpen);

  useLayoutEffect(() => {
    const closed = wasSummaryOpen.current && !summaryOpen;
    wasSummaryOpen.current = summaryOpen;

    if (closed && !showSummaryDialog && focusIsLost()) {
      focusOn(pageHeading(actionsRef.current));
    }
  }, [showSummaryDialog, summaryOpen]);

  const exportDisabled = exportReason !== null || report === null;

  let completenessAlert: ReactNode = null;

  if (report?.completeness && completeness === "capped" && !isError) {
    completenessAlert = (
      <Alert role="note">
        <AlertDescription>
          {describeIncompleteReport(report.completeness)}
        </AlertDescription>
      </Alert>
    );
  } else if (completeness === "unknown" && !isError) {
    completenessAlert = (
      <Alert role="note">
        <AlertDescription>
          Couldn’t confirm that these totals include every gift in this period.
        </AlertDescription>
      </Alert>
    );
  }

  let chartsContent: ReactNode = null;

  if (showEmptyState) {
    chartsContent = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No settled giving to report yet</EmptyTitle>
          <EmptyDescription>
            Giving appears here once gifts are settled.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (!isError && (report || isLoading)) {
    chartsContent = (
      <ReportsCharts
        donors={donors}
        giving={giving}
        coverage={describeChartCoverage(report)}
        group={group}
        period={period ?? "Selected period"}
        isLoading={isLoading}
        isIncomplete={completeness === "capped" || completeness === "unknown"}
        currency={reportCurrency(report)}
        currencyNotice={reportCurrencyNotice(report)}
        onRetry={onRetry}
        isEmpty={!isLoading && !hasGiving}
      />
    );
  }

  return (
    <PageShell
      title={REPORTS_PAGE_META.title}
      description={
        period
          ? `Net giving by ${group.singular}, after refunds and corrections. Period: ${period}.`
          : REPORTS_PAGE_META.description
      }
      density={REPORTS_PAGE_META.density}
      actions={
        <div ref={actionsRef} className="flex flex-wrap items-center gap-2">
          {controls}
          {showSummaryDialog ? (
            <span key="giving-summary-slot" ref={summaryTriggerView}>
              <GivingSummaryDialog
                text={summaryText}
                open={summaryOpen}
                onOpenChange={setSummaryOpen}
                refreshFailed={refreshFailed}
                onRetry={onRetry}
                copyDisabledReason={summaryCopyReason}
              />
            </span>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            {...exportButtonProps}
            disabled={exportButtonProps.disabled || exportDisabled}
            focusableWhenDisabled
            aria-describedby={exportReason ? exportReasonId : undefined}
            onClick={() => {
              if (!exportDisabled) {
                runDetached(
                  download(crmReportExportHref(report), {
                    failures: { 422: TOO_MUCH_GIVING },
                  }),
                );
              }
            }}
          >
            Export CSV
          </Button>
          {exportReason ? (
            <span id={exportReasonId} className="text-xs text-muted-foreground">
              {exportReason}
            </span>
          ) : null}
        </div>
      }
    >
      <div
        className="flex flex-col gap-6"
        aria-busy={isUpdating || isRefreshing || undefined}
      >
        {notice}
        {isUpdating ? (
          <p role="status" className="text-sm text-muted-foreground">
            Updating report… The figures below are from the previous selection.
          </p>
        ) : null}
        {isError ? (
          <div key="report-load-error" ref={failureView}>
            <ReportsErrorAlert message={queryError} onRetry={onRetry} />
          </div>
        ) : null}
        {refreshFailed && !summaryOpen ? (
          <div key="report-refresh-notice" ref={failureView}>
            <DataGridRefreshNotice
              className="px-0"
              error={{
                title: "Couldn’t refresh this report",
                message:
                  "These are the last loaded figures. They may be out of date.",
                onRetry,
              }}
            />
          </div>
        ) : null}

        {completenessAlert}
        {isLoading ? (
          <>
            <p
              className="text-sm font-medium text-muted-foreground"
              role="status"
            >
              Loading reports…
            </p>
            <KpiSkeletonRow />
          </>
        ) : (
          <KpiRow kpis={kpis} unavailable={isError || !report} />
        )}

        {shortcuts}

        {showFunds ? (
          <ButtonLink
            variant="outline"
            size="sm"
            className="self-start sm:hidden"
            href={`#${FUNDS_HEADING_ID}`}
          >
            <ArrowDown aria-hidden="true" />
            Jump to {group.plural}
          </ButtonLink>
        ) : null}

        {chartsContent}

        {showFunds ? (
          <FundsGrid
            funds={funds}
            headingId={FUNDS_HEADING_ID}
            group={group}
            rowsShown={describeRowsShown(report)}
          />
        ) : null}

        {/* Its own fixed period and scope, so it follows the figures for the
            selection instead of pushing the funds list down. */}
        {givingTrend}
      </div>
    </PageShell>
  );
}

export default function MissionControlReports({
  givingTrend,
}: {
  givingTrend?: ReactNode;
}) {
  const [
    { group: linkedGroup, period: periodKey, funds: fundsShown },
    setSelection,
  ] = useQueryStates(reportSearchParams);

  const isRemovedReport = linkedGroup === REMOVED_REPORT;
  const group: CrmReportGroup = isRemovedReport ? "funds" : linkedGroup;

  const choose = (
    choice: Partial<inferParserType<typeof reportSearchParams>>,
  ) =>
    runDetached(setSelection(isRemovedReport ? { group, ...choice } : choice));

  const range = useMemo(() => crmReportPeriodRange(periodKey), [periodKey]);

  const selection = useMemo<CrmReportSelection>(
    () =>
      group === "funds" && fundsShown === "organization"
        ? { ...range, fundKind: "organization" }
        : range,
    [fundsShown, group, range],
  );

  const reportQuery = useAdminCrmReport(group, selection);
  const response = reportQuery.report;

  const report = useMemo(
    () => (response?.totals ? { ...response, totals: response.totals } : null),
    [response],
  );

  const missingTotals = response !== null && !report;
  const errorMessage = formatQueryErrorMessage(reportQuery.error);

  return (
    <ReportsPageView
      notice={
        isRemovedReport ? (
          <Alert role="note">
            <AlertDescription>That report no longer exists.</AlertDescription>
          </Alert>
        ) : null
      }
      givingTrend={givingTrend}
      shortcuts={
        <OrganizationFundShortcuts
          period={range}
          periodLabel={PERIOD_LABELS[periodKey]}
        />
      }
      controls={
        <>
          <ToggleGroup
            aria-label="Group by"
            variant="outline"
            size="sm"
            value={[group]}
            onValueChange={(values) => {
              const value = values[0];
              const matched = GROUPS.find((candidate) => candidate === value);

              if (matched) {
                choose({ group: matched });
              }
            }}
          >
            <ToggleGroupItem value="funds">Fund</ToggleGroupItem>
            <ToggleGroupItem value="missionaries">Missionary</ToggleGroupItem>
            <ToggleGroupItem value="donors">Donor</ToggleGroupItem>
          </ToggleGroup>
          {group === "funds" ? (
            <ToggleGroup
              aria-label="Funds shown"
              variant="outline"
              size="sm"
              value={[fundsShown]}
              onValueChange={(values) => {
                const value = values[0];

                const matched = FUNDS_SHOWN.find(
                  (candidate) => candidate === value,
                );

                if (matched) {
                  choose({ funds: matched });
                }
              }}
            >
              <ToggleGroupItem value="all">All funds</ToggleGroupItem>
              <ToggleGroupItem value="organization">
                Organization funds
              </ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          <Select
            value={periodKey}
            // Lets the trigger show "All time", not the stored key "all".
            items={PERIOD_LABELS}
            onValueChange={(value) => {
              if (value) {
                choose({ period: value });
              }
            }}
          >
            <SelectTrigger aria-label="Period">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {Object.entries(PERIOD_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </>
      }
      isUpdating={reportQuery.isUpdating}
      isRefreshing={reportQuery.isRefreshing}
      refreshFailed={reportQuery.refreshError !== null}
      errorMessage={errorMessage}
      hasLoadedData={report !== null}
      isError={reportQuery.isError || missingTotals}
      isLoading={reportQuery.isLoading}
      onRetry={() => runDetached(reportQuery.onRefresh())}
      report={report}
    />
  );
}
