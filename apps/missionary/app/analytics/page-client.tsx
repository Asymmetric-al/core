"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAuth, useDonationMetrics } from "@asym/lib/hooks";
import { OFFLINE_GIFTS_NOT_SHOWN } from "@asym/lib/payments/payment-status-language";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { MONEY_UNAVAILABLE } from "@asym/missionary/components/money-units";
import { useSessionReadFailure } from "@asym/missionary/components/session-read-failure";
import {
  WorkerRecordNotSetUp,
  WorkerRecordStatus,
} from "@asym/missionary/components/worker-record-not-set-up";
import { PageHeader } from "@asym/ui/components/page-header";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { ChevronDown } from "lucide-react";
import dynamic from "next/dynamic";
import * as React from "react";

import {
  formatMoney,
  givingMix,
  givingYear,
  hasGiftsToReport,
  monthlyYearOverYear,
  partnerRetention,
  YEAR_OVER_YEAR_SERIES,
  yearOverYearTable,
} from "./analytics-model";
import type { YearOverYearMonth } from "./analytics-model";
import type { GivingDay, GivingLastYear } from "@asym/lib/hooks";

// Recharts loads only on this page, after the numbers have rendered.
const YearOverYearChart = dynamic(() => import("./analytics-charts"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

const YEAR_OVER_YEAR_TITLE = "The last 12 months beside the year before";

interface ShareBarStyle extends React.CSSProperties {
  "--share": string;
}

function Region({
  title,
  description,
  className,
  children,
}: {
  title: string;
  description?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const titleId = React.useId();

  return (
    <Card role="region" aria-labelledby={titleId} className={className}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId}>{title}</h2>
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function StatRegion({
  title,
  value,
  comparison,
}: {
  title: string;
  value: string;
  comparison: string;
}) {
  const titleId = React.useId();

  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle>
          <h2
            id={titleId}
            className="text-sm font-normal text-muted-foreground"
          >
            {title}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <div className="@container/stat">
          <p className="text-2xl font-semibold tracking-tight tabular-nums wrap-anywhere text-foreground @min-[14rem]/stat:text-3xl">
            {value}
          </p>
        </div>
        <p className="text-sm text-muted-foreground">{comparison}</p>
      </CardContent>
    </Card>
  );
}

function YearOverYearTable({
  months,
  currency,
}: {
  months: YearOverYearMonth[];
  currency: string;
}) {
  const { period, rows } = yearOverYearTable(months);

  return (
    <Collapsible className="mt-3 min-w-0">
      <CollapsibleTrigger
        render={(props, state) => (
          <Button {...props} variant="outline" size="sm">
            Monthly amounts
            <ChevronDown
              data-icon="inline-end"
              aria-hidden
              className={state.open ? "rotate-180" : undefined}
            />
          </Button>
        )}
      />
      <CollapsibleContent className="pt-3">
        <Table>
          <TableCaption>{`${YEAR_OVER_YEAR_TITLE}, ${period}`}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Month</TableHead>
              <TableHead scope="col">
                <span className="block text-end whitespace-normal">
                  {YEAR_OVER_YEAR_SERIES.thisYear}
                </span>
              </TableHead>
              <TableHead scope="col">
                <span className="block text-end whitespace-normal">
                  {YEAR_OVER_YEAR_SERIES.lastYear}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((month) => (
              <TableRow key={month.key}>
                <TableHead scope="row">{month.name}</TableHead>
                <TableCell>
                  <span className="block text-end tabular-nums">
                    {formatMoney(month.thisYearCents, currency)}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="block text-end tabular-nums">
                    {formatMoney(month.lastYearCents, currency)}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CollapsibleContent>
    </Collapsible>
  );
}

function changeSentence(
  changePct: number | null,
  priorCents: number | null,
  currency: string | null,
) {
  if (!currency) {
    return MONEY_UNAVAILABLE;
  }

  if (changePct === null) {
    return "Nothing to compare with from the year before";
  }

  if (changePct === 0) {
    return `The same as the 12 months before (${formatMoney(priorCents, currency)})`;
  }

  return `${changePct > 0 ? "Up" : "Down"} ${Math.abs(changePct)}% on the 12 months before (${formatMoney(priorCents, currency)})`;
}

function typicalGiftDescription(year: ReturnType<typeof givingYear>) {
  if (year.giftCount === 0) {
    return "No completed gifts in this period";
  }

  if (!year.currency) {
    const count = year.giftCount === 1 ? "One gift" : `${year.giftCount} gifts`;

    return `${count}. ${MONEY_UNAVAILABLE}`;
  }

  if (year.giftCount === 1) {
    return "One completed gift in the last 12 months";
  }

  return `Middle of ${year.giftCount} gifts · average ${formatMoney(year.averageGiftCents, year.currency)}`;
}

function AnalyticsContent({
  days,
  lastYear,
  now,
}: {
  days: GivingDay[];
  lastYear: GivingLastYear;
  now: Date;
}) {
  const year = givingYear(days, lastYear, now);
  const retention = partnerRetention(lastYear);
  const mix = givingMix(days, now);
  const months = monthlyYearOverYear(days, now);

  const chartData = months.map((month) => ({
    label: month.label,
    thisYear: month.thisYearCents,
    lastYear: month.lastYearCents,
  }));

  const bestMonth = [...months].sort(
    (a, b) => b.thisYearCents - a.thisYearCents,
  )[0];

  if (!hasGiftsToReport(days, now)) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            No completed gifts in the last 12 months.
          </p>
          <p className="text-sm text-muted-foreground">
            {OFFLINE_GIFTS_NOT_SHOWN}
          </p>
        </CardContent>
      </Card>
    );
  }

  // Unused kinds are left out rather than shown as 0%; swatches match the
  // home chart's bars.
  const mixRows = [
    {
      kind: "recurring",
      label: "Recurring",
      cents: mix.recurringCents,
      swatch: "bg-chart-1",
    },
    {
      kind: "one-time",
      label: "One-time",
      cents: mix.oneTimeCents,
      swatch: "bg-chart-2",
    },
    {
      kind: "offline",
      label: "Offline (cash and checks)",
      cents: mix.offlineCents,
      swatch: "bg-chart-3",
    },
  ].filter(
    (row): row is typeof row & { cents: number } =>
      row.cents !== null && row.cents > 0,
  );

  const mixTotal = mixRows.reduce((sum, row) => sum + row.cents, 0);

  const share = (cents: number) =>
    mixTotal > 0 ? Math.round((cents / mixTotal) * 100) : 0;

  let givingMixContent: React.ReactNode;

  if (year.giftCount === 0) {
    givingMixContent = (
      <p className="text-sm text-muted-foreground">
        No completed gifts in the last 12 months.
      </p>
    );
  } else if (year.currency) {
    givingMixContent = (
      <div className="flex flex-col gap-4">
        <div
          role="img"
          aria-label={mixRows
            .map((row) => `${row.label} ${share(row.cents)}%`)
            .join(", ")}
          className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
        >
          {mixRows.map((row) => {
            const barStyle: ShareBarStyle = {
              "--share": `${(row.cents / mixTotal) * 100}%`,
            };

            return (
              <div
                key={row.kind}
                data-kind={row.kind}
                className={cn(
                  "h-full w-(--share) first:rounded-l-full last:rounded-r-full",
                  row.swatch,
                )}
                style={barStyle}
              />
            );
          })}
        </div>
        <ul className="flex flex-col gap-3">
          {mixRows.map((row) => (
            <li
              key={row.kind}
              className="flex items-center justify-between gap-3 text-sm"
            >
              <span className="flex items-center gap-2 text-foreground">
                <span
                  aria-hidden
                  className={cn("size-2.5 shrink-0 rounded-full", row.swatch)}
                />
                {row.label}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {`${formatMoney(row.cents, year.currency)} · ${share(row.cents)}%`}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  } else {
    givingMixContent = (
      <p className="text-sm text-muted-foreground">{MONEY_UNAVAILABLE}</p>
    );
  }

  return (
    <div className="@container/stats flex flex-col gap-6">
      {/* Three across only when the column, not the viewport, is wide enough: the expanded sidebar takes 13rem at md. */}
      <div className="grid gap-4 md:@2xl/stats:grid-cols-3">
        <StatRegion
          title="Given in the last 12 months"
          value={formatMoney(year.last12Cents, year.currency)}
          comparison={changeSentence(
            year.changePct,
            year.prior12Cents,
            year.currency,
          )}
        />
        <StatRegion
          title="Partners who gave again"
          value={retention.ratePct === null ? "—" : `${retention.ratePct}%`}
          comparison={
            retention.priorPartners === 0
              ? "No partners gave in the year before"
              : `${retention.retainedPartners} of ${retention.priorPartners} ${retention.priorPartners === 1 ? "partner" : "partners"} from the year before gave again`
          }
        />
        <StatRegion
          title="Typical gift"
          value={formatMoney(year.medianGiftCents, year.currency)}
          comparison={typicalGiftDescription(year)}
        />
      </div>
      <p className="text-sm text-muted-foreground">{OFFLINE_GIFTS_NOT_SHOWN}</p>

      <Region
        title={YEAR_OVER_YEAR_TITLE}
        description={
          bestMonth && bestMonth.thisYearCents > 0
            ? `Each month of the last 12 against the same month a year earlier. Your strongest month was ${bestMonth.label} (${formatMoney(bestMonth.thisYearCents, year.currency)}).`
            : "Each month of the last 12 against the same month a year earlier."
        }
      >
        {year.currency ? (
          <>
            <div className="h-72">
              <YearOverYearChart data={chartData} currency={year.currency} />
            </div>
            <YearOverYearTable months={months} currency={year.currency} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{MONEY_UNAVAILABLE}</p>
        )}
      </Region>

      <Region
        title="How people gave"
        description="The last 12 months by kind of gift."
      >
        {givingMixContent}
      </Region>
    </div>
  );
}

const INCOMPLETE_ANSWER = new Error("The giving of the last year is missing.");

export default function AnalyticsPage() {
  // Route VT owns the entrance when active; only animate on plain mounts.
  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const { profile, loading, readFailed } = useAuth();

  const sessionFailure = useSessionReadFailure(
    readFailed,
    "your giving history",
  );

  const metrics = useDonationMetrics(loading ? "" : (profile?.id ?? ""));
  const { asOf, givingDays, lastYear } = metrics;
  const pending = loading || metrics.isLoading;
  const loadRetryButton = React.useRef<HTMLButtonElement>(null);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: loadRetryButton,
    error:
      metrics.error ??
      (!pending && profile?.id && lastYear === null ? INCOMPLETE_ANSWER : null),
    loading: pending,
    onRetry: metrics.retry,
    landing: pageHeading,
  });

  let pageBody: React.ReactNode;

  if (isWorkerRecordNotSetUpError(metrics.error)) {
    pageBody = <WorkerRecordNotSetUp />;
  } else if (loadRetry.error) {
    pageBody = (
      <Card ref={failureView}>
        <CardContent className="flex flex-col items-start gap-3">
          <p
            key={loadRetry.failedRetries}
            role="alert"
            className="text-sm font-medium text-foreground"
          >
            We couldn’t load your giving history.
          </p>
          <Button
            ref={loadRetryButton}
            variant="outline"
            size="sm"
            disabled={loadRetry.retrying}
            focusableWhenDisabled
            onClick={loadRetry.retry}
          >
            {loadRetry.retrying ? "Trying again…" : "Try again"}
          </Button>
        </CardContent>
      </Card>
    );
  } else if (!loading && !profile?.id) {
    pageBody = sessionFailure ?? (
      <p role="status">Your giving history is unavailable in this account.</p>
    );
  } else if (pending || !asOf || !lastYear) {
    pageBody = (
      <div
        role="status"
        aria-label="Loading analytics"
        className="@container/stats flex flex-col gap-6"
      >
        <div className="grid gap-4 md:@2xl/stats:grid-cols-3">
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="h-32 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  } else {
    pageBody = (
      <AnalyticsContent days={givingDays} lastYear={lastYear} now={asOf} />
    );
  }

  return (
    <div
      className={cn(
        "mx-auto flex max-w-6xl flex-col gap-6 pb-20",
        !withinRouteVt && "animate-in fade-in duration-300",
      )}
    >
      <WorkerRecordStatus
        notSetUp={isWorkerRecordNotSetUpError(metrics.error)}
      />
      <PageHeader
        title="Analytics"
        description="How your support has changed over the last year."
      />
      {/* The error view stays up while Try again runs, keeping its focus. */}
      {pageBody}
    </div>
  );
}
