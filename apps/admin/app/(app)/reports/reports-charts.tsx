"use client";

import { isSupportedCurrency, minorUnitExponent } from "@asym/api/money";
import { useIsMobile, useIsTablet } from "@asym/lib/hooks/use-mobile";
import { ChartCard } from "@asym/ui/components/primitives/chart-wrappers";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@asym/ui/components/shadcn/chart";
import type { ChartConfig } from "@asym/ui/components/shadcn/chart";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import dynamic from "next/dynamic";

import { isNumber } from "../_lib/route-guards";
import { useState } from "react";
import type { ReactNode } from "react";

import { FUND_GROUP_LABELS } from "./report-model";

export interface GivingByFundPoint {
  label: string;
  amount: number;
}

export interface DonorsByFundPoint {
  label: string;
  donors: number;
}

interface ReportsChartsProps {
  group?: { singular: string; plural: string; title: string };
  giving: GivingByFundPoint[];
  donors: DonorsByFundPoint[];
  coverage: string;
  period: string;
  isEmpty: boolean;
  isLoading?: boolean;
  isError?: boolean;
  isIncomplete?: boolean;
  currency?: string | null;
  currencyNotice?: string | null;
  onRetry?: () => void;
}

function currencyFormatters(currency: string | null | undefined) {
  const code =
    currency && isSupportedCurrency(currency) ? currency.toUpperCase() : "USD";

  const exponent = minorUnitExponent(code);

  return {
    exact: new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    }),
    compact: new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      notation: "compact",
      maximumFractionDigits: exponent === 0 ? 0 : 1,
    }),
  };
}

const givingConfig = {
  amount: { label: "Giving", color: "var(--chart-1)" },
} satisfies ChartConfig;

const donorsConfig = {
  donors: { label: "Donors", color: "var(--chart-2)" },
} satisfies ChartConfig;

function ChartSkeleton({ height }: { height: number }) {
  return (
    <div
      role="status"
      aria-label="Loading chart"
      className="w-full animate-pulse rounded-xl bg-muted/40"
      style={{ height }}
    />
  );
}

const GivingChart = dynamic<{
  title: string;
  data: GivingByFundPoint[];
  currency: string | null | undefined;
}>(
  async () => {
    const [{ Bar, BarChart, CartesianGrid, XAxis, YAxis }, { GroupAxisLabel }] =
      await Promise.all([import("recharts"), import("./group-axis-label")]);

    function GivingChartInner({
      title,
      data,
      currency,
    }: {
      title: string;
      data: GivingByFundPoint[];
      currency: string | null | undefined;
    }) {
      const { exact, compact } = currencyFormatters(currency);

      return (
        <div className="h-72 w-full">
          <ChartContainer config={givingConfig} layout="fill">
            <BarChart
              accessibilityLayer
              aria-label={title}
              data={data}
              layout="vertical"
              margin={{ left: 8, right: 16 }}
            >
              <CartesianGrid horizontal={false} />
              <XAxis
                type="number"
                dataKey="amount"
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => compact.format(value)}
              />
              <YAxis
                type="category"
                dataKey="label"
                tick={GroupAxisLabel}
                tickLine={false}
                axisLine={false}
                width={150}
              />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    formatter={(value) =>
                      isNumber(value) ? exact.format(value) : String(value)
                    }
                  />
                }
              />
              <Bar dataKey="amount" fill="var(--color-amount)" radius={4} />
            </BarChart>
          </ChartContainer>
        </div>
      );
    }

    return GivingChartInner;
  },
  { ssr: false, loading: () => <ChartSkeleton height={288} /> },
);

const DonorsChart = dynamic<{ title: string; data: DonorsByFundPoint[] }>(
  async () => {
    const [{ Bar, BarChart, CartesianGrid, XAxis, YAxis }, { GroupAxisLabel }] =
      await Promise.all([import("recharts"), import("./group-axis-label")]);

    function DonorsChartInner({
      title,
      data,
    }: {
      title: string;
      data: DonorsByFundPoint[];
    }) {
      return (
        <div className="h-72 w-full">
          <ChartContainer config={donorsConfig} layout="fill">
            <BarChart
              accessibilityLayer
              aria-label={title}
              data={data}
              layout="vertical"
              margin={{ left: 8, right: 16 }}
            >
              <CartesianGrid horizontal={false} />
              <XAxis
                type="number"
                dataKey="donors"
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <YAxis
                type="category"
                dataKey="label"
                tick={GroupAxisLabel}
                tickLine={false}
                axisLine={false}
                width={150}
              />
              <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
              <Bar dataKey="donors" fill="var(--color-donors)" radius={4} />
            </BarChart>
          </ChartContainer>
        </div>
      );
    }

    return DonorsChartInner;
  },
  { ssr: false, loading: () => <ChartSkeleton height={288} /> },
);

type ChartKind = "giving" | "donors";

export function ReportsCharts({
  donors,
  giving,
  coverage,
  period,
  isEmpty,
  isLoading = false,
  isError = false,
  isIncomplete = false,
  currency = null,
  currencyNotice = null,
  onRetry,
  group = FUND_GROUP_LABELS,
}: ReportsChartsProps) {
  const isMobile = useIsMobile();
  const isTablet = useIsTablet();
  const [shown, setShown] = useState<ChartKind>("giving");
  const compareDonors = group.singular !== "donor";
  const { exact } = currencyFormatters(currency);

  const state = {
    isEmpty,
    isLoading,
    isError: isError || isIncomplete,
    onRetry,
    headingLevel: 2,
    errorTitle: isIncomplete
      ? "Charts need a complete report"
      : "The chart could not load",
    errorMessage: isIncomplete
      ? "Choose a shorter period to compare all settled gifts. The partial records remain listed below."
      : "Load the report again to see this comparison.",
  } as const;

  const givingTitle = `Giving by ${group.singular}`;
  const donorsTitle = `Donors by ${group.singular}`;

  const charts = {
    giving: {
      title: givingTitle,
      description:
        currencyNotice === null
          ? `Net giving, largest first. Period: ${period}.`
          : `Period: ${period}.`,
      summary:
        currencyNotice ??
        `Net giving after refunds and corrections. Period: ${period}. ${giving.map((point) => `${point.label}: ${exact.format(point.amount)}`).join("; ")}.`,
      isEmpty: isEmpty || currencyNotice !== null,
      emptyMessage: currencyNotice ?? "No settled giving yet.",
      body: (
        <GivingChart title={givingTitle} data={giving} currency={currency} />
      ),
    },
    donors: {
      title: donorsTitle,
      description:
        currencyNotice === null
          ? `Different donors giving to each ${group.singular}, highest net giving first. Period: ${period}.`
          : `Different donors giving to each ${group.singular}. Period: ${period}.`,
      summary: `Distinct donors per ${group.singular}, not an additive total. Period: ${period}. ${donors.map((point) => `${point.label}: ${point.donors.toLocaleString("en-US")} ${point.donors === 1 ? "donor" : "donors"}`).join("; ")}.`,
      isEmpty,
      emptyMessage: "No donors yet.",
      body: <DonorsChart title={donorsTitle} data={donors} />,
    },
  } satisfies Record<
    ChartKind,
    {
      title: string;
      description: string;
      summary: string;
      isEmpty: boolean;
      emptyMessage: string;
      body: ReactNode;
    }
  >;

  if ((isMobile || isTablet) && compareDonors) {
    const chart = charts[shown];

    return (
      <ChartCard
        {...state}
        role="region"
        aria-label={`By ${group.singular}`}
        title={`By ${group.singular}`}
        description={chart.description}
        summary={chart.summary}
        note={coverage}
        isEmpty={chart.isEmpty}
        emptyMessage={chart.emptyMessage}
        actions={
          <ToggleGroup
            aria-label="Chart"
            variant="outline"
            size="sm"
            value={[shown]}
            onValueChange={(next) => {
              const [value] = next;

              if (value === "giving" || value === "donors") {
                setShown(value);
              }
            }}
          >
            <ToggleGroupItem value="giving">Giving</ToggleGroupItem>
            <ToggleGroupItem value="donors">Donors</ToggleGroupItem>
          </ToggleGroup>
        }
      >
        {chart.body}
      </ChartCard>
    );
  }

  return (
    <div className={compareDonors ? "grid gap-6 lg:grid-cols-2" : "grid gap-6"}>
      <ChartCard
        {...state}
        role="region"
        aria-label={charts.giving.title}
        title={charts.giving.title}
        description={charts.giving.description}
        summary={charts.giving.summary}
        note={coverage}
        isEmpty={charts.giving.isEmpty}
        emptyMessage={charts.giving.emptyMessage}
      >
        {charts.giving.body}
      </ChartCard>
      {compareDonors ? (
        <ChartCard
          {...state}
          role="region"
          aria-label={charts.donors.title}
          title={charts.donors.title}
          description={charts.donors.description}
          summary={charts.donors.summary}
          note={coverage}
          emptyMessage={charts.donors.emptyMessage}
        >
          {charts.donors.body}
        </ChartCard>
      ) : null}
    </div>
  );
}
