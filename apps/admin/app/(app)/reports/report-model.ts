import { formatCurrency } from "@asym/lib/utils";
import { format, parseISO } from "date-fns";
import { TrendingUp, DollarSign, Users, Receipt } from "lucide-react";

import type { DonorsByFundPoint, GivingByFundPoint } from "./reports-charts";
import type { AdminCrmReportResponse } from "@asym/database/types";
import type React from "react";

import { mixedCurrencyNotice } from "@/features/mission-control/components/giving-trend-card";
import { RESTRICTION_CLASS_LABELS } from "@/features/mission-control/components/organization-fund-shortcuts";

/** Cap chart series so long fund lists stay legible; the endpoint already sorts by amount desc. */
export const TOP_FUNDS = 8;

export interface ReportKpi {
  label: string;
  value: string;
  context: string;
  icon: React.ComponentType<{ className?: string }>;
  unavailableReason?: string;
}

function rowCurrencies(metadata: Record<string, unknown> | undefined) {
  const value = metadata?.currencies;
  return Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === "string")
        .map((code) => code.toUpperCase())
    : [];
}

export function reportCurrencies(
  report: AdminCrmReportResponse | null,
): string[] {
  return [
    ...new Set(
      (report?.rows ?? []).flatMap((row) => rowCurrencies(row.metadata)),
    ),
  ].sort();
}

export function describeCurrencies(codes: readonly string[]): string {
  if (codes.length <= 2) return codes.join(" and ");
  return `${codes.slice(0, -1).join(", ")} and ${codes.at(-1)}`;
}

function toDollars(amountCents: number): number {
  return amountCents / 100;
}

const NO_AVERAGE_ACROSS_CURRENCIES =
  "Gifts in different currencies can't be averaged.";

export function reportCurrencyNotice(
  report: AdminCrmReportResponse | null,
): string | null {
  const currencies = reportCurrencies(report);
  return currencies.length > 1
    ? mixedCurrencyNotice({ currency: null, currencies }, "net giving")
    : null;
}

/** All KPI figures come from the report totals — no fabricated benchmarks. */
export function deriveReportKpis(
  report: AdminCrmReportResponse | null,
): ReportKpi[] {
  const totals = report?.totals;
  const amount = toDollars(totals?.amountCents ?? 0);
  const gifts = totals?.giftCount ?? 0;
  const donors = totals?.donorCount ?? 0;
  const average = gifts > 0 ? amount / gifts : 0;
  const notice = reportCurrencyNotice(report);

  return [
    {
      context: "Settled gifts, after refunds and corrections",
      icon: DollarSign,
      label: "Net giving",
      value: formatCurrency(amount),
      unavailableReason: notice ?? undefined,
    },
    {
      context: "Settled gifts",
      icon: Receipt,
      label: "Gifts",
      value: gifts.toLocaleString("en-US"),
    },
    {
      context: "Per settled gift",
      icon: TrendingUp,
      label: "Average gift",
      value: formatCurrency(average),
      unavailableReason: notice ? NO_AVERAGE_ACROSS_CURRENCIES : undefined,
    },
    {
      context: "Different people who gave",
      icon: Users,
      label: "Donors",
      value: donors.toLocaleString("en-US"),
    },
  ];
}

export function deriveGivingByFund(
  report: AdminCrmReportResponse | null,
): GivingByFundPoint[] {
  return (report?.rows ?? []).slice(0, TOP_FUNDS).map((row) => ({
    amount: toDollars(row.amountCents),
    label: row.label,
  }));
}

export function deriveDonorsByFund(
  report: AdminCrmReportResponse | null,
): DonorsByFundPoint[] {
  return (report?.rows ?? []).slice(0, TOP_FUNDS).map((row) => ({
    donors: row.donorCount,
    label: row.label,
  }));
}

function formatDay(value: string) {
  return format(parseISO(value), "MMM d, yyyy");
}

/** The period the report covers, from its date filters. */
export function describeReportPeriod(
  report: AdminCrmReportResponse | null,
): string {
  const from = report?.filters.dateFrom ?? null;
  const to = report?.filters.dateTo ?? null;
  if (from && to) return `${formatDay(from)} – ${formatDay(to)}`;
  if (from) return `Since ${formatDay(from)}`;
  if (to) return `Through ${formatDay(to)}`;
  return "All time";
}

/** Says which funds the charts show, so a capped chart never hides that. */
export function describeChartCoverage(
  report: AdminCrmReportResponse | null,
): string {
  const { singular, plural } = reportGroupLabels(report);
  const funds = report?.rows.length ?? 0;
  if (funds > TOP_FUNDS) {
    return `Top ${TOP_FUNDS} of ${funds} ${plural} by net giving; every ${singular} is listed below.`;
  }
  return funds === 1
    ? `The one ${singular} with giving.`
    : `All ${funds} ${plural}.`;
}

export interface FundRow {
  id: string;
  label: string;
  amountCents: number;
  giftCount: number;
  donorCount: number;
  /** Share of all completed giving, 0–1; null when the report holds more than one currency. */
  share: number | null;
  lastGiftAt: string | null;
  restrictionClass: string | null;
  currencies: string[];
}

function restrictionClassLabel(metadata: Record<string, unknown>) {
  if (metadata.fundKind !== "organization") return null;
  const value = metadata.restrictionClass;
  return value === "unrestricted" || value === "purpose_restricted"
    ? RESTRICTION_CLASS_LABELS[value]
    : null;
}

/** Every fund in the report, with its share of total giving. */
export function deriveFundRows(
  report: AdminCrmReportResponse | null,
): FundRow[] {
  const total = report?.totals.amountCents ?? 0;
  const shareOf = (amountCents: number) =>
    total > 0 ? amountCents / total : 0;
  const acrossCurrencies = reportCurrencies(report).length > 1;
  return (report?.rows ?? []).map((row) => ({
    id: row.id,
    label: row.label,
    amountCents: row.amountCents,
    giftCount: row.giftCount,
    donorCount: row.donorCount,
    share: acrossCurrencies ? null : shareOf(row.amountCents),
    lastGiftAt: row.lastGiftAt,
    restrictionClass: restrictionClassLabel(row.metadata ?? {}),
    currencies: rowCurrencies(row.metadata),
  }));
}

/**
 * A plain-text giving summary to paste into an email or a board report:
 * totals, the average gift and the top fund with its share, from the same
 * report the page shows (amounts exact, from cents). Across currencies it
 * adds nothing: the KPIs' notice and the counts, no figure and no share.
 * Null when nothing was given, so no empty summary is offered.
 */
export function buildGivingSummaryText(
  report: AdminCrmReportResponse | null,
): string | null {
  const totals = report?.totals;
  if (!report || !totals || totals.rowCount === 0 || totals.amountCents === 0) {
    return null;
  }
  const period = describeReportPeriod(report);
  const periodLead = /^(All|Since|Through)\b/.test(period)
    ? period.charAt(0).toLowerCase() + period.slice(1)
    : period;
  const gifts = totals.giftCount;
  const counts = `${gifts.toLocaleString("en-US")} ${gifts === 1 ? "gift" : "gifts"} by ${totals.donorCount.toLocaleString("en-US")} ${totals.donorCount === 1 ? "donor" : "donors"}`;
  const notice = reportCurrencyNotice(report);
  const average = gifts > 0 ? toDollars(totals.amountCents) / gifts : 0;
  const lines = notice
    ? [
        `Giving summary, ${periodLead}`,
        notice,
        `${counts.charAt(0).toUpperCase()}${counts.slice(1)}.`,
        NO_AVERAGE_ACROSS_CURRENCIES,
      ]
    : [
        `Giving summary, ${periodLead}`,
        `Net giving (after refunds): ${formatCurrency(toDollars(totals.amountCents))} from ${counts}.`,
        `Average gift: ${formatCurrency(average)}.`,
      ];
  if (report.completeness?.complete === false) {
    const limit = report.completeness.donationLimit;
    lines.splice(
      1,
      0,
      limit === null
        ? "Incomplete report: these totals may omit gifts from this period."
        : `Incomplete report: totals cover only the most recent ${limit.toLocaleString("en-US")} gifts in this period.`,
    );
  } else if (report.completeness?.complete !== true) {
    lines.splice(
      1,
      0,
      "Couldn’t confirm that these totals include every gift in this period.",
    );
  }
  const top = report.rows.reduce<(typeof report.rows)[number] | null>(
    (best, row) => (!best || row.amountCents > best.amountCents ? row : best),
    null,
  );
  if (!notice && top && top.amountCents > 0) {
    const share = (top.amountCents / totals.amountCents) * 100;
    lines.push(
      `Top ${reportGroupLabels(report).singular}: ${top.label}, ${formatCurrency(toDollars(top.amountCents))} (${share.toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}% of giving).`,
    );
  }
  return lines.join("\n");
}

export function reportGroupLabels(report: AdminCrmReportResponse | null) {
  switch (report?.slice) {
    case "missionaries":
      return {
        singular: "missionary",
        plural: "missionaries",
        title: "Missionaries",
      };
    case "donors":
      return { singular: "donor", plural: "donors", title: "Donors" };
    default:
      return { singular: "fund", plural: "funds", title: "Funds" };
  }
}
