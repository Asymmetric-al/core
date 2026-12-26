"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { answeredCode } from "@asym/database/worker-record-state";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";

export interface ChartDataPoint {
  date: string;
  value: number;
}

export interface MonthlyChartDataPoint {
  month: string;
  year: number;
  recurring: number;
  oneTime: number;
  offline: number;
  total: number;
}

export interface MetricData {
  total: number | null;
  /** Percent change vs the prior period; null when the prior period had no gifts. */
  change: number | null;
  trend: "up" | "down" | "neutral";
  data: ChartDataPoint[];
}

export interface GivingDay {
  amountCents: number;
  currency: string | null;
  date: string;
  type: string | null;
  status: string | null;
}

export interface GivingLastYear {
  giftCount: number;
  medianGiftCents: number | null;
  priorPartners: number;
  retainedPartners: number;
}

export interface DonationMetrics {
  currency: string | null;
  noGifts: boolean;
  thisMonth: MetricData;
  lastMonth: MetricData;
  yearToDate: MetricData;
  monthlyBreakdown: MonthlyChartDataPoint[];
  givingDays: GivingDay[];
  lastYear: GivingLastYear | null;
  asOf: Date | null;
  isLoading: boolean;
  error: Error | null;
  retry: () => void;
}

const HISTORY_MONTHS = 13;
const COMPARISON_HISTORY_MONTHS = 25;

/**
 * Calendar keys in the viewer's time zone, not UTC: a gift at 11pm on the
 * last day of a month belongs to that month wherever the viewer is.
 */
function localMonthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function localDayKey(date: Date): string {
  return `${localMonthKey(date)}-${String(date.getDate()).padStart(2, "0")}`;
}

interface RawDonation {
  id: string;
  amount: number;
  currency?: string | null;
  donation_type?: string | null;
  created_at: string;
  /** The day the gift was given (SQL DATE); entry time is the fallback. */
  gift_date?: string | null;
  status?: string | null;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * When a gift counts: its gift date, read as a local calendar day (a bare
 * "2026-02-01" would otherwise parse as UTC midnight and slip a day west of
 * UTC), or the time it was recorded when there is no gift date.
 */
function giftTime(d: RawDonation): Date {
  const match = d.gift_date ? DATE_ONLY.exec(d.gift_date) : null;

  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  return new Date(d.created_at);
}

interface ShownMoneyQualification {
  shown: boolean;
  currency: string | null;
}

interface MetricChange {
  change: number | null;
  trend: "up" | "down" | "neutral";
}

interface MetricsApiPayload {
  error?: string;
  limited?: boolean;
  donations?: RawDonation[];
  currency?: string | null;
  lastYear?: GivingLastYear;
}

function isStringValue(value: unknown): value is string {
  return typeof value === "string";
}

function isNumberValue(value: unknown): value is number {
  return typeof value === "number";
}

function isRawDonationCandidate(value: unknown): value is {
  id?: unknown;
  amount?: unknown;
  currency?: unknown;
  donation_type?: unknown;
  created_at?: unknown;
  gift_date?: unknown;
  status?: unknown;
} {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRawDonation(value: unknown): value is RawDonation {
  return (
    isRawDonationCandidate(value) &&
    isStringValue(value.id) &&
    isNumberValue(value.amount) &&
    (value.currency === undefined ||
      value.currency === null ||
      isStringValue(value.currency)) &&
    (value.donation_type === undefined ||
      value.donation_type === null ||
      isStringValue(value.donation_type)) &&
    isStringValue(value.created_at) &&
    (value.gift_date === undefined ||
      value.gift_date === null ||
      isStringValue(value.gift_date)) &&
    (value.status === undefined ||
      value.status === null ||
      isStringValue(value.status))
  );
}

function isGivingLastYear(value: unknown): value is GivingLastYear {
  return (
    typeof value === "object" &&
    value !== null &&
    "giftCount" in value &&
    isNumberValue(value.giftCount) &&
    "medianGiftCents" in value &&
    (value.medianGiftCents === null || isNumberValue(value.medianGiftCents)) &&
    "priorPartners" in value &&
    isNumberValue(value.priorPartners) &&
    "retainedPartners" in value &&
    isNumberValue(value.retainedPartners)
  );
}

function isMetricsApiCandidate(value: unknown): value is {
  error?: unknown;
  limited?: unknown;
  donations?: unknown;
  currency?: unknown;
  lastYear?: unknown;
} {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMetricsApiPayload(value: unknown): value is MetricsApiPayload {
  if (!isMetricsApiCandidate(value)) {
    return false;
  }

  return (
    (value.error === undefined || isStringValue(value.error)) &&
    (value.limited === undefined || typeof value.limited === "boolean") &&
    (value.donations === undefined ||
      (Array.isArray(value.donations) &&
        value.donations.every(isRawDonation))) &&
    (value.currency === undefined ||
      value.currency === null ||
      isStringValue(value.currency)) &&
    (value.lastYear === undefined || isGivingLastYear(value.lastYear))
  );
}

/**
 * The one currency of the completed gifts the dashboard shows, judged by the
 * date each is counted on. Gifts fetched only for the comparison window but
 * outside every shown period don't count, so an old gift in another currency
 * can't blank the charts. `shown` is false when no completed gift is shown.
 */
function qualifyShownMoney(
  donations: RawDonation[],
  now: Date,
  months: number,
): ShownMoneyQualification {
  const breakdownStart = new Date(
    now.getFullYear(),
    now.getMonth() - (HISTORY_MONTHS - 1),
    1,
  );

  const historyStart = new Date(now);
  historyStart.setMonth(historyStart.getMonth() - months);
  // Last year's year-to-date comparison reaches back to 1 January when the
  // history covers it.
  const lastYearStart = new Date(now.getFullYear() - 1, 0, 1);

  const shownStart =
    lastYearStart >= historyStart && lastYearStart < breakdownStart
      ? lastYearStart
      : breakdownStart;

  let currency: string | null = null;
  let shown = false;
  let total = 0;

  for (const d of donations) {
    if (d.status !== "completed" || giftTime(d) < shownStart) {
      continue;
    }

    shown = true;
    total += d.amount;

    if (
      !d.currency ||
      (currency !== null && d.currency !== currency) ||
      !Number.isSafeInteger(d.amount) ||
      d.amount < 0 ||
      !Number.isSafeInteger(total)
    ) {
      return { shown, currency: null };
    }

    currency = d.currency;
  }

  return { shown, currency };
}

/**
 * Sums completed gifts per local calendar day over the inclusive range; every
 * day in the range is present, zero-filled.
 */
function aggregateByDay(
  donations: RawDonation[],
  startDate: Date,
  endDate: Date,
): ChartDataPoint[] {
  const dayMap = new Map<string, number>();

  let current = new Date(startDate);

  while (current <= endDate) {
    const key = localDayKey(current);
    dayMap.set(key, 0);
    const next = new Date(current);
    next.setDate(next.getDate() + 1);
    current = next;
  }

  donations.forEach((d) => {
    const date = giftTime(d);

    if (date >= startDate && date <= endDate && d.status === "completed") {
      const key = localDayKey(date);
      dayMap.set(key, (dayMap.get(key) ?? 0) + d.amount);
    }
  });

  return [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value }));
}

function formatMonth(isoMonth: string): string {
  const parts = isoMonth.split("-");
  const year = parts[0] ?? "2024";
  const month = parts[1] ?? "01";

  const date = new Date(
    Number.parseInt(year, 10),
    Number.parseInt(month, 10) - 1,
    1,
  );

  return date.toLocaleDateString("en-US", { month: "short" });
}

/**
 * Sums completed gifts per local calendar month, split by donation type, for
 * the `months` months ending with the month of `now` (zero-filled).
 */
function aggregateByMonth(
  donations: RawDonation[],
  months: number,
  now: Date,
): MonthlyChartDataPoint[] {
  const monthMap = new Map<
    string,
    { recurring: number; oneTime: number; offline: number }
  >();

  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = localMonthKey(d);
    monthMap.set(key, { recurring: 0, oneTime: 0, offline: 0 });
  }

  donations.forEach((d) => {
    if (d.status !== "completed") {
      return;
    }

    const date = giftTime(d);
    const key = localMonthKey(date);
    const entry = monthMap.get(key);

    if (entry) {
      const amount = d.amount;

      if (d.donation_type === "recurring") {
        entry.recurring += amount;
      } else if (d.donation_type === "one_time") {
        entry.oneTime += amount;
      } else if (d.donation_type === "offline") {
        entry.offline += amount;
      }
    }
  });

  return [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, { recurring, oneTime, offline }]) => ({
      month: formatMonth(key),
      year: Number(key.slice(0, 4)),
      recurring,
      oneTime,
      offline,
      total: recurring + oneTime + offline,
    }));
}

function calculateChange(current: number, previous: number): MetricChange {
  if (previous === 0) {
    // No prior amount to compare against: a percentage would be invented.
    return { change: null, trend: "neutral" };
  }

  const change = ((current - previous) / previous) * 100;
  let trend: MetricChange["trend"] = "neutral";

  if (change > 0) {
    trend = "up";
  } else if (change < 0) {
    trend = "down";
  }

  return {
    change: Math.round(change * 10) / 10,
    trend,
  };
}

const EMPTY_DONATIONS: RawDonation[] = [];

interface MetricsMoney {
  donations: RawDonation[];
  listed: boolean;
  currency: string | null;
  /** False when the response carried no money qualification at all. */
  moneyQualified: boolean;
  lastYear: GivingLastYear | null;
}

const EMPTY_MONEY: MetricsMoney = {
  donations: EMPTY_DONATIONS,
  listed: false,
  currency: null,
  moneyQualified: false,
  lastYear: null,
};

interface MetricsRequest {
  missionaryId: string;
  query: string;
  calendarAnchor: Date | null;
  isLoading: boolean;
  error: Error | null;
  attempt: number;
  money: MetricsMoney;
}

type MetricsEvent =
  | {
      type: "start";
      missionaryId: string;
      query: string;
      at: Date;
      attempt: number;
    }
  | {
      type: "settled";
      missionaryId: string;
      query: string;
      attempt: number;
      error: Error | null;
      money?: MetricsMoney;
    };

function metricsRequest(
  previous: MetricsRequest,
  event: MetricsEvent,
): MetricsRequest {
  if (event.type === "start") {
    const enabled = Boolean(event.missionaryId);

    return {
      missionaryId: event.missionaryId,
      query: event.query,
      calendarAnchor: event.at,
      isLoading: enabled,
      error: null,
      attempt: event.attempt,
      money: EMPTY_MONEY,
    };
  }

  if (
    previous.missionaryId !== event.missionaryId ||
    previous.query !== event.query ||
    previous.attempt !== event.attempt
  ) {
    return previous;
  }

  return {
    ...previous,
    isLoading: false,
    error: event.error,
    money: event.money ?? previous.money,
  };
}

/**
 * Fetches `/api/missionaries/:missionaryId/metrics` and derives this-month,
 * last-month and year-to-date totals with comparisons, plus the monthly
 * breakdown.
 */
export function useDonationMetrics(
  missionaryId: string,
  options: { months?: number } = {},
): DonationMetrics {
  const months = options.months ?? COMPARISON_HISTORY_MONTHS;
  const query = `?months=${months}`;

  const [state, dispatch] = useReducer(metricsRequest, {
    missionaryId: "",
    query: "",
    calendarAnchor: null,
    isLoading: true,
    error: null,
    attempt: 0,
    money: EMPTY_MONEY,
  });

  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  useEffect(() => {
    const at = new Date();
    dispatch({ type: "start", missionaryId, query, at, attempt });

    if (!missionaryId) {
      return () => undefined;
    }

    let isMounted = true;
    const controller = new AbortController();

    const fetchDonations = async () => {
      try {
        const response = await ownApiFetch(
          `/api/missionaries/${missionaryId}/metrics${query}&month=${localMonthKey(at)}`,
          { signal: controller.signal },
        );

        if (!isMounted) {
          return;
        }

        if (!response.ok) {
          const refusal: unknown =
            response.status === 409
              ? await response.json().catch(() => null)
              : null;

          throw Object.assign(
            new Error(`HTTP error! status: ${response.status}`),
            { status: response.status, code: answeredCode(refusal) },
          );
        }

        const rawResult: unknown = await response.json();

        if (!isMounted) {
          return;
        }

        if (!isMetricsApiPayload(rawResult)) {
          throw new Error("Failed to fetch donations");
        }

        if (rawResult.error) {
          throw new Error(rawResult.error);
        }

        if (rawResult.limited === true) {
          throw new Error("Donation metrics are unavailable.");
        }

        dispatch({
          type: "settled",
          missionaryId,
          query,
          attempt,
          error: null,
          money: {
            donations: rawResult.donations ?? [],
            listed: Array.isArray(rawResult.donations),
            currency: rawResult.currency ?? null,
            moneyQualified: rawResult.currency !== undefined,
            lastYear: rawResult.lastYear ?? null,
          },
        });
      } catch (error_) {
        if (!isMounted) {
          return;
        }

        dispatch({
          type: "settled",
          missionaryId,
          query,
          attempt,
          error:
            error_ instanceof Error
              ? error_
              : new Error("Failed to fetch donations"),
        });
      }
    };

    fetchDonations().catch(() => undefined);

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [missionaryId, query, attempt]);

  const matchesRequest =
    Boolean(missionaryId) &&
    state.missionaryId === missionaryId &&
    state.query === query;

  const donations = matchesRequest ? state.money.donations : EMPTY_DONATIONS;
  const listed = matchesRequest && state.money.listed;
  const currency = matchesRequest ? state.money.currency : null;
  const moneyQualified = matchesRequest && state.money.moneyQualified;
  const calendarAnchor = matchesRequest ? state.calendarAnchor : null;
  const error = matchesRequest ? state.error : null;

  const metrics = useMemo((): Omit<
    DonationMetrics,
    "lastYear" | "asOf" | "isLoading" | "error" | "retry"
  > => {
    const givingDays = donations.map((donation) => ({
      amountCents: donation.amount,
      currency: donation.currency ?? null,
      date: giftTime(donation).toISOString(),
      type: donation.donation_type ?? null,
      status: donation.status ?? null,
    }));

    const qualified =
      calendarAnchor === null || !moneyQualified
        ? { shown: false, currency: null }
        : qualifyShownMoney(donations, calendarAnchor, months);

    // With no completed gift in any shown period the totals are zero; the
    // fetch's own currency still lets them read as "$0".
    const shownCurrency = qualified.shown ? qualified.currency : currency;

    const noGifts =
      calendarAnchor !== null &&
      listed &&
      moneyQualified &&
      !qualified.shown &&
      shownCurrency === null;

    if (calendarAnchor === null || shownCurrency === null) {
      const unavailable: MetricData = {
        total: null,
        change: null,
        trend: "neutral",
        data: [],
      };

      return {
        currency: null,
        noGifts,
        thisMonth: unavailable,
        lastMonth: unavailable,
        yearToDate: unavailable,
        monthlyBreakdown: [],
        givingDays,
      };
    }

    const now = calendarAnchor;

    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(thisMonthStart.getTime() - 1);

    const twoMonthsAgoStart = new Date(
      now.getFullYear(),
      now.getMonth() - 2,
      1,
    );

    const yearStart = new Date(now.getFullYear(), 0, 1);
    const lastYearStart = new Date(now.getFullYear() - 1, 0, 1);

    const lastYearSameDay = new Date(
      now.getFullYear() - 1,
      now.getMonth(),
      now.getDate(),
    );

    // The metrics API returns `months` of gifts (see
    // packages/api/src/missionaries/metrics.ts).
    const historyStart = new Date(now);
    historyStart.setMonth(historyStart.getMonth() - months);

    // Half-open [start, end) windows: a month ends where the next one starts,
    // so gifts made during a month's last day are counted.
    const sumPeriod = (start: Date, end: Date) =>
      donations
        .filter((d) => {
          const date = giftTime(d);

          return date >= start && date < end && d.status === "completed";
        })
        .reduce((sum, d) => sum + d.amount, 0);

    const thisMonthTotal = sumPeriod(thisMonthStart, nextMonthStart);
    const lastMonthTotal = sumPeriod(lastMonthStart, thisMonthStart);
    const twoMonthsAgoTotal = sumPeriod(twoMonthsAgoStart, lastMonthStart);
    const ytdTotal = sumPeriod(yearStart, now);
    const lastYtdTotal = sumPeriod(lastYearStart, lastYearSameDay);

    const thisMonthChange = calculateChange(thisMonthTotal, lastMonthTotal);
    const lastMonthChange = calculateChange(lastMonthTotal, twoMonthsAgoTotal);

    // Last year's year-to-date window starts before the fetched history for
    // every month after January; a partial prior total would give a wrong
    // percentage, so report no comparison instead.
    const ytdChange: Pick<MetricData, "change" | "trend"> =
      lastYearStart < historyStart
        ? { change: null, trend: "neutral" }
        : calculateChange(ytdTotal, lastYtdTotal);

    return {
      currency: shownCurrency,
      noGifts: false,
      thisMonth: {
        total: thisMonthTotal,
        ...thisMonthChange,
        data: aggregateByDay(donations, thisMonthStart, now),
      },
      lastMonth: {
        total: lastMonthTotal,
        ...lastMonthChange,
        data: aggregateByDay(donations, lastMonthStart, lastMonthEnd),
      },
      yearToDate: {
        total: ytdTotal,
        ...ytdChange,
        data: aggregateByDay(donations, yearStart, now),
      },
      monthlyBreakdown: aggregateByMonth(donations, HISTORY_MONTHS, now),
      givingDays,
    };
  }, [donations, listed, currency, moneyQualified, months, calendarAnchor]);

  const loading = missionaryId
    ? !matchesRequest ||
      state.attempt !== attempt ||
      state.isLoading ||
      state.calendarAnchor === null
    : state.missionaryId === "" &&
      (state.isLoading || state.calendarAnchor === null);

  return {
    ...metrics,
    noGifts: metrics.noGifts && matchesRequest && !loading && error === null,
    lastYear: matchesRequest ? state.money.lastYear : null,
    asOf: calendarAnchor,
    isLoading: loading,
    error,
    retry,
  };
}
