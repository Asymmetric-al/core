import {
  formatMoney,
  isSupportedCurrency,
  minorUnitExponent,
} from "@asym/api/money";
import { format, parseISO } from "date-fns";
import { TrendingUp, DollarSign, Users, Receipt } from "lucide-react";

import type { DonorsByFundPoint, GivingByFundPoint } from "./reports-charts";
import type {
  AdminCrmReportCompleteness,
  AdminCrmReportResponse,
  CrmReportRow,
} from "@asym/database/types";
import type React from "react";

import { mixedCurrencyNotice } from "@/features/mission-control/components/mixed-currency-notice";
import { RESTRICTION_CLASS_LABELS } from "@/features/mission-control/components/organization-fund-shortcuts";

import { isString } from "../_lib/route-guards";

/** Cap chart series so long fund lists stay legible; the endpoint already sorts by amount desc. */
export const TOP_FUNDS = 8;

export type LoadedReport = Omit<
  AdminCrmReportResponse,
  "audit" | "completeness"
> &
  Partial<Pick<AdminCrmReportResponse, "audit" | "completeness">>;

export interface ReportKpi {
  label: string;
  value: string;
  context: string;
  icon: React.ComponentType<{ className?: string }>;
  unavailableReason?: string;
}

export const FUND_GROUP_LABELS = {
  singular: "fund",
  plural: "funds",
  title: "Funds",
};

export function readReportCompleteness(
  report: { completeness?: AdminCrmReportCompleteness } | null,
): AdminCrmReportCompleteness | undefined {
  return report?.completeness;
}

export function reportGroupLabels(report: LoadedReport | null) {
  switch (report?.slice) {
    case "missionaries": {
      return {
        singular: "missionary",
        plural: "missionaries",
        title: "Missionaries",
      };
    }

    case "donors": {
      return { singular: "donor", plural: "donors", title: "Donors" };
    }

    case "funds":
    case undefined: {
      return { singular: "fund", plural: "funds", title: "Funds" };
    }

    default: {
      return { singular: "fund", plural: "funds", title: "Funds" };
    }
  }
}

function resolveSingleCurrency(
  currencies: readonly string[],
  hasUnknownCurrency: boolean,
  hasMixedCurrencies: boolean,
): string | null {
  if (hasUnknownCurrency || hasMixedCurrencies) {
    return null;
  }

  if (currencies.length === 1) {
    return currencies[0] ?? "USD";
  }

  return "USD";
}

function inspectRowCurrency(row: CrmReportRow) {
  const metadata = row.metadata;
  const known = new Set<string>();

  let hasUnknownCurrency =
    metadata?.hasUnknownCurrency === true ||
    (row.amountCents === null && metadata?.hasMixedCurrencies !== true);

  const rawList = Array.isArray(metadata?.currencies)
    ? metadata.currencies
    : null;

  if (rawList !== null) {
    if (rawList.length === 0 && row.giftCount > 0) {
      hasUnknownCurrency = true;
    }

    for (const entry of rawList) {
      if (!isString(entry)) {
        continue;
      }

      const trimmed = entry.trim();

      if (!trimmed || trimmed.toLowerCase() === "unknown") {
        hasUnknownCurrency = true;
      } else if (isSupportedCurrency(trimmed)) {
        known.add(trimmed.toUpperCase());
      } else {
        hasUnknownCurrency = true;
      }
    }
  } else if (isString(metadata?.currency)) {
    const trimmed = metadata.currency.trim();

    if (isSupportedCurrency(trimmed)) {
      known.add(trimmed.toUpperCase());
    } else if (trimmed) {
      hasUnknownCurrency = true;
    }
  }

  const currencies = [...known].sort();

  const hasMixedCurrencies =
    currencies.length > 1 || metadata?.hasMixedCurrencies === true;

  const currency = resolveSingleCurrency(
    currencies,
    hasUnknownCurrency,
    hasMixedCurrencies,
  );

  return {
    currencies,
    currency,
    hasMixedCurrencies,
    hasUnknownCurrency,
  };
}

function inspectReportCurrency(
  report: LoadedReport | null,
): ReturnType<typeof inspectRowCurrency> {
  if (!report || report.rows.length === 0) {
    return {
      currency: null,
      currencies: [],
      hasMixedCurrencies: false,
      hasUnknownCurrency: false,
    };
  }

  const known = new Set<string>();

  let hasUnknownCurrency =
    report.totals.hasUnknownCurrency === true ||
    (report.totals.amountCents === null &&
      report.totals.hasMixedCurrencies !== true);

  if (Array.isArray(report.totals.currencies)) {
    for (const entry of report.totals.currencies) {
      const trimmed = entry.trim();

      if (!trimmed || trimmed.toLowerCase() === "unknown") {
        hasUnknownCurrency = true;
      } else if (isSupportedCurrency(trimmed)) {
        known.add(trimmed.toUpperCase());
      } else {
        hasUnknownCurrency = true;
      }
    }
  }

  for (const row of report.rows) {
    const rowState = inspectRowCurrency(row);

    for (const code of rowState.currencies) {
      known.add(code);
    }

    if (rowState.hasUnknownCurrency) {
      hasUnknownCurrency = true;
    }
  }

  if (
    known.size === 0 &&
    !hasUnknownCurrency &&
    isString(report.totals.currency) &&
    isSupportedCurrency(report.totals.currency)
  ) {
    known.add(report.totals.currency.toUpperCase());
  }

  const knownCodes = [...known].sort();

  const hasMixedCurrencies =
    knownCodes.length > 1 || report.totals.hasMixedCurrencies === true;

  const currencies = hasUnknownCurrency
    ? [...knownCodes, "unknown"]
    : knownCodes;

  const currency = resolveSingleCurrency(
    knownCodes,
    hasUnknownCurrency,
    hasMixedCurrencies,
  );

  return {
    currency,
    currencies,
    hasMixedCurrencies,
    hasUnknownCurrency,
  };
}

export function reportCurrency(report: LoadedReport | null): string | null {
  return inspectReportCurrency(report).currency;
}

export function describeCurrencies(codes: readonly string[]): string {
  if (codes.length <= 2) {
    return codes.join(" and ");
  }

  return `${codes.slice(0, -1).join(", ")} and ${codes.at(-1)}`;
}

function toMajorUnits(minorUnits: number, currency: string): number {
  return minorUnits / 10 ** minorUnitExponent(currency);
}

const NO_AVERAGE_ACROSS_CURRENCIES =
  "Gifts in different currencies can't be averaged.";

const NO_AVERAGE_UNKNOWN_CURRENCY =
  "Some gifts in this period have no currency recorded, so average gift can't be calculated.";

export function reportCurrencyNotice(
  report: LoadedReport | null,
): string | null {
  const state = inspectReportCurrency(report);

  if (!state.hasMixedCurrencies && !state.hasUnknownCurrency) {
    return null;
  }

  return mixedCurrencyNotice(
    { currency: null, currencies: state.currencies },
    "net giving",
  );
}

/** All KPI figures come from the report totals — no fabricated benchmarks. */
export function deriveReportKpis(report: LoadedReport | null): ReportKpi[] {
  const totals = report?.totals;
  const state = inspectReportCurrency(report);
  const amountMinorUnits = totals?.amountCents ?? 0;
  const gifts = totals?.giftCount ?? 0;
  const donors = totals?.donorCount ?? 0;

  const averageMinorUnits =
    gifts > 0 ? Math.round(amountMinorUnits / gifts) : 0;

  const notice = reportCurrencyNotice(report);
  const displayCurrency = state.currency ?? "USD";

  let averageUnavailableReason: string | undefined;

  if (notice) {
    averageUnavailableReason = state.hasUnknownCurrency
      ? NO_AVERAGE_UNKNOWN_CURRENCY
      : NO_AVERAGE_ACROSS_CURRENCIES;
  }

  return [
    {
      context: "Settled gifts, after refunds and corrections",
      icon: DollarSign,
      label: "Net giving",
      value: notice
        ? "—"
        : formatMoney(amountMinorUnits, displayCurrency, "en-US"),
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
      value: notice
        ? "—"
        : formatMoney(averageMinorUnits, displayCurrency, "en-US"),
      unavailableReason: averageUnavailableReason,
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
  report: LoadedReport | null,
): GivingByFundPoint[] {
  if (!report || reportCurrencyNotice(report) !== null) {
    return [];
  }

  const currency = reportCurrency(report) ?? "USD";

  return report.rows.slice(0, TOP_FUNDS).flatMap((row) =>
    row.amountCents === null
      ? []
      : {
          amount: toMajorUnits(row.amountCents, currency),
          label: row.label,
        },
  );
}

export function deriveDonorsByFund(
  report: LoadedReport | null,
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
export function describeReportPeriod(report: LoadedReport | null): string {
  const from = report?.filters.dateFrom ?? null;
  const to = report?.filters.dateTo ?? null;

  if (from && to) {
    return `${formatDay(from)} – ${formatDay(to)}`;
  }

  if (from) {
    return `Since ${formatDay(from)}`;
  }

  if (to) {
    return `Through ${formatDay(to)}`;
  }

  return "All time";
}

/** Says which funds the charts show, so a capped chart never hides that. */
export function describeChartCoverage(report: LoadedReport | null): string {
  const { singular, plural } = reportGroupLabels(report);
  const funds = report?.totals.rowCount ?? 0;

  if (funds > TOP_FUNDS) {
    const count = funds.toLocaleString("en-US");

    if (reportCurrencyNotice(report) !== null) {
      return report?.rowsTruncated
        ? `Showing ${TOP_FUNDS} of ${count} ${plural}.`
        : `Showing ${TOP_FUNDS} of ${count} ${plural}. Every ${singular} is listed below.`;
    }

    const top = `Top ${TOP_FUNDS} of ${count} ${plural} by net giving`;

    return report?.rowsTruncated
      ? `${top}.`
      : `${top}; every ${singular} is listed below.`;
  }

  return funds === 1
    ? `The one ${singular} with giving.`
    : `All ${funds} ${plural}.`;
}

export function describeRowsShown(report: LoadedReport | null): string | null {
  if (!report?.rowsTruncated) {
    return null;
  }

  const { plural } = reportGroupLabels(report);
  const listed = report.rows.length.toLocaleString("en-US");
  const all = report.totals.rowCount.toLocaleString("en-US");

  return `The ${listed} largest of ${all} ${plural} are listed. Export the CSV for all of them.`;
}

export function describeIncompleteReport(
  completeness: AdminCrmReportCompleteness,
): string {
  const { donationLimit, withinLimit } = completeness;

  if (withinLimit === true) {
    return "Incomplete report: a fund, missionary or donor in this period couldn’t be read.";
  }

  if (donationLimit === null) {
    return "Incomplete report: these totals may omit gifts from this period.";
  }

  return `Incomplete report: totals cover only the most recent ${donationLimit.toLocaleString("en-US")} gifts in this period.`;
}

export interface FundRow {
  id: string;
  label: string;
  amountCents: number | null;
  giftCount: number;
  donorCount: number;
  /** Share of all completed giving, 0–1; null when the report holds more than one currency. */
  share: number | null;
  lastGiftAt: string | null;
  restrictionClass: string | null;
  currencies: string[];
  currency: string | null;
  hasUnknownCurrency: boolean;
}

function restrictionClassLabel(row: CrmReportRow) {
  const metadata = row.metadata;

  if (metadata?.fundKind !== "organization") {
    return null;
  }

  const value = metadata.restrictionClass;

  return value === "unrestricted" || value === "purpose_restricted"
    ? RESTRICTION_CLASS_LABELS[value]
    : null;
}

/** Every fund in the report, with its share of total giving. */
export function deriveFundRows(report: LoadedReport | null): FundRow[] {
  const total = report?.totals.amountCents ?? 0;

  const shareOf = (amountCents: number) =>
    total > 0 ? amountCents / total : 0;

  const unqualifiedReport = reportCurrencyNotice(report) !== null;

  return (report?.rows ?? []).map((row) => {
    const currencyState = inspectRowCurrency(row);

    return {
      id: row.id,
      label: row.label,
      amountCents: row.amountCents,
      giftCount: row.giftCount,
      donorCount: row.donorCount,
      share:
        unqualifiedReport || !currencyState.currency || row.amountCents === null
          ? null
          : shareOf(row.amountCents),
      lastGiftAt: row.lastGiftAt,
      restrictionClass: restrictionClassLabel(row),
      currencies: currencyState.currencies,
      currency: currencyState.currency,
      hasUnknownCurrency: currencyState.hasUnknownCurrency,
    };
  });
}

/**
 * A plain-text giving summary to paste into an email or a board report:
 * totals, the average gift and the top fund with its share, from the same
 * report the page shows (amounts exact, from cents). Across currencies it
 * adds nothing: the KPIs' notice and the counts, no figure and no share.
 * Null when nothing was given, so no empty summary is offered.
 */
export function buildGivingSummaryText(
  report: LoadedReport | null,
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
  const state = inspectReportCurrency(report);
  const notice = reportCurrencyNotice(report);
  const displayCurrency = state.currency ?? "USD";
  const amountCents = totals.amountCents ?? 0;
  const averageMinorUnits = gifts > 0 ? Math.round(amountCents / gifts) : 0;

  const lines = notice
    ? [
        `Giving summary, ${periodLead}`,
        notice,
        `${counts.charAt(0).toUpperCase()}${counts.slice(1)}.`,
        state.hasUnknownCurrency
          ? NO_AVERAGE_UNKNOWN_CURRENCY
          : NO_AVERAGE_ACROSS_CURRENCIES,
      ]
    : [
        `Giving summary, ${periodLead}`,
        `Net giving (after refunds): ${formatMoney(amountCents, displayCurrency, "en-US")} from ${counts}.`,
        `Average gift: ${formatMoney(averageMinorUnits, displayCurrency, "en-US")}.`,
      ];

  const completeness = readReportCompleteness(report);

  if (completeness?.complete === false) {
    lines.splice(1, 0, describeIncompleteReport(completeness));
  } else if (completeness?.complete !== true) {
    lines.splice(
      1,
      0,
      "Couldn’t confirm that these totals include every gift in this period.",
    );
  }

  let top = { amountCents: 0, label: "" };

  for (const { amountCents: cents, label } of report.rows) {
    if (cents !== null && cents > top.amountCents) {
      top = { amountCents: cents, label };
    }
  }

  if (!notice && top.amountCents > 0) {
    const share = (top.amountCents / amountCents) * 100;
    lines.push(
      `Top ${reportGroupLabels(report).singular}: ${top.label}, ${formatMoney(top.amountCents, displayCurrency, "en-US")} (${share.toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}% of giving).`,
    );
  }

  return lines.join("\n");
}
