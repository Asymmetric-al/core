/**
 * Giving analytics from completed gifts. Pure functions so the numbers are
 * testable; amounts are cents and months are the viewer's local calendar
 * months.
 */

import { summarizeMoney } from "@asym/missionary/components/money-units";

import type { GivingDay, GivingLastYear } from "@asym/lib/hooks";

const MONTH_LABEL = new Intl.DateTimeFormat("en-US", { month: "short" });
const MONTH_NAME = new Intl.DateTimeFormat("en-US", { month: "long" });

const MONTH_AND_YEAR = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
});

export { formatCents as formatMoney } from "@asym/missionary/components/money-units";

/** The two series of the year-over-year chart, as its legend names them. */
export const YEAR_OVER_YEAR_SERIES = {
  thisYear: "Last 12 months",
  lastYear: "Year before",
} as const;

/**
 * The reporting periods, in whole calendar months: the last 12 are this month
 * and the 11 before (what the chart shows), and the prior 12 come before them.
 */
function periods(now: Date) {
  const lastStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const priorStart = new Date(now.getFullYear(), now.getMonth() - 23, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);

  return { priorStart, lastStart, end };
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function completed(days: GivingDay[]) {
  return days.filter((gift) => gift.status === "completed");
}

/** Gifts dated in [from, to). */
function between(days: GivingDay[], from: Date, to: Date) {
  return days.filter((gift) => {
    const date = new Date(gift.date);

    return date >= from && date < to;
  });
}

function sum(days: GivingDay[]) {
  return days.reduce((total, gift) => total + gift.amountCents, 0);
}

export function hasGiftsToReport(days: GivingDay[], now: Date): boolean {
  const { priorStart, end } = periods(now);

  return between(completed(days), priorStart, end).length > 0;
}

/** The last 12 months of giving against the 12 months before. */
export function givingYear(
  days: GivingDay[],
  { giftCount, medianGiftCents }: GivingLastYear,
  now: Date,
) {
  const done = completed(days);
  const { priorStart, lastStart, end } = periods(now);
  const last = between(done, lastStart, end);
  const prior = between(done, priorStart, lastStart);
  const { currency } = summarizeMoney([...last, ...prior]);
  const last12Cents = currency ? sum(last) : null;
  const prior12Cents = currency ? sum(prior) : null;

  return {
    currency,
    last12Cents,
    prior12Cents,
    changePct:
      last12Cents !== null && prior12Cents !== null && prior12Cents > 0
        ? Math.round(((last12Cents - prior12Cents) / prior12Cents) * 100)
        : null,
    giftCount,
    averageGiftCents:
      last12Cents !== null && giftCount > 0
        ? Math.round(last12Cents / giftCount)
        : null,
    // The typical gift: one large gift can't pull it up the way it can an average.
    medianGiftCents: currency ? medianGiftCents : null,
  };
}

/**
 * Of the partners who gave in the 12 months before the last 12, the share
 * who gave again in the last 12. Gifts without a partner are left out.
 */
export function partnerRetention({
  priorPartners,
  retainedPartners,
}: GivingLastYear) {
  return {
    priorPartners,
    retainedPartners,
    ratePct:
      priorPartners > 0
        ? Math.round((retainedPartners / priorPartners) * 100)
        : null,
  };
}

/** Each of the last 12 months beside the same month a year earlier. */
export function monthlyYearOverYear(days: GivingDay[], now: Date) {
  const { priorStart, end } = periods(now);
  const done = between(completed(days), priorStart, end);

  if (!summarizeMoney(done).currency) {
    return [];
  }

  const totals = new Map<string, number>();

  for (const gift of done) {
    const key = monthKey(new Date(gift.date));
    totals.set(key, (totals.get(key) ?? 0) + gift.amountCents);
  }

  return Array.from({ length: 12 }, (_, index) => {
    const month = new Date(now.getFullYear(), now.getMonth() - 11 + index, 1);
    const yearBefore = new Date(month.getFullYear() - 1, month.getMonth(), 1);

    return {
      key: monthKey(month),
      label: MONTH_LABEL.format(month),
      thisYearCents: totals.get(monthKey(month)) ?? 0,
      lastYearCents: totals.get(monthKey(yearBefore)) ?? 0,
    };
  });
}

export type YearOverYearMonth = ReturnType<typeof monthlyYearOverYear>[number];

/** The first day of the month a key names ("2025-12"). */
function monthFromKey(key: string): Date {
  const [year = 0, month = 1] = key.split("-").map(Number);

  return new Date(year, month - 1, 1);
}

/**
 * The year-over-year months for the chart's data table: each month named in
 * full, with its year only when the 12 months cross into a new year, and the
 * period they cover ("December 2025 to November 2026").
 */
export function yearOverYearTable(months: YearOverYearMonth[]) {
  const first = months[0];
  const last = months.at(-1);

  if (!first || !last) {
    return { period: "", rows: [] };
  }

  const start = monthFromKey(first.key);
  const end = monthFromKey(last.key);

  const name =
    start.getFullYear() === end.getFullYear() ? MONTH_NAME : MONTH_AND_YEAR;

  return {
    period: `${MONTH_AND_YEAR.format(start)} to ${MONTH_AND_YEAR.format(end)}`,
    rows: months.map((month) => ({
      ...month,
      name: name.format(monthFromKey(month.key)),
    })),
  };
}

/** The last 12 months of giving by how people gave. */
export function givingMix(days: GivingDay[], now: Date) {
  const { lastStart, end } = periods(now);
  const last = between(completed(days), lastStart, end);
  const { currency } = summarizeMoney(last);

  const byType = (type: "recurring" | "one_time" | "offline") =>
    currency ? sum(last.filter((gift) => gift.type === type)) : null;

  return {
    recurringCents: byType("recurring"),
    oneTimeCents: byType("one_time"),
    offlineCents: byType("offline"),
  };
}
