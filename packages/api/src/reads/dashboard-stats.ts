import { z } from "zod";

import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../admin/contribution-shared/effective-values";
import type { ContributionAdjustmentRecord } from "../admin/contribution-shared/effective-values";
import { normalizeSharedPaymentStatus } from "../admin/contribution-shared/row-contract";
import { loadPostedEffectiveLinesForStaff } from "../shared/line-based-gifts";

import type { RequestSessionClient } from "../shared/request-session-client";

type QueryError = { message?: string } | null;

/** Full calendar months before the current month in the giving trend. */
export const GIVING_TREND_FULL_MONTHS = 12;

const UNKNOWN_CURRENCY = "unknown";
const PAGE_SIZE = 1000;

/** Match Reports' bounded adjustment requests rather than one long ID URL. */
const ADJUSTMENT_ID_CHUNK = 150;

export interface GivingTrendMonth {
  /** UTC calendar month, `YYYY-MM`. */
  month: string;
  /** True for the current month: gifts so far, not a finished month. */
  soFar: boolean;
  /** Effectively settled records by canonical gift month, refunded ones included. */
  giftCount: number;
  /**
   * Settled giving after applied amount/currency corrections and refunds, in
   * cents. Null when the period's gifts do
   * not share one known currency, because amounts in different currencies
   * cannot be added together.
   */
  netCents: number | null;
}

export interface GivingTrend {
  /** Inclusive UTC start of the first month. */
  periodStart: string;
  /** When the read ran: the end of the current month's "so far". */
  asOf: string;
  /**
   * The one ISO currency shared by every gift in the period; null when there
   * are no gifts, several currencies, or a gift without a currency.
   */
  currency: string | null;
  /**
   * Every currency seen in the period, sorted (`unknown` for a gift without
   * one); empty when there are no gifts.
   */
  currencies: string[];
  /** Oldest first: 12 full months, then the current month. */
  months: GivingTrendMonth[];
}

export interface DashboardStats {
  crmRecordCount: number;
  totalMissionaries: number;
  totalDonationsThisMonth: number;
  /** Settled giving since the 1st after amount corrections and refunds, in cents. */
  revenueThisMonthCents: number;
  activeFundsCount: number;
  /** Settled giving by UTC month with the same corrections and refund rule. */
  givingTrend: GivingTrend;
}

export type DashboardStatsClient = Pick<RequestSessionClient, "from" | "rpc">;

const settledGiftSchema = z.object({
  id: z.string().min(1),
  amount: z.int().nullable(),
  refund_amount: z.int().nullable(),
  currency: z.string().nullable(),
  status: z.string().nullable(),
  gift_date: z.string().nullable(),
  created_at: z.string().nullable(),
});

type SettledGiftRow = z.infer<typeof settledGiftSchema>;

const giftPageSchema = z.array(settledGiftSchema);

const homeCountsSchema = z.tuple([
  z.object({
    crm_record_count: z.int().nonnegative(),
    missionary_count: z.int().nonnegative(),
    active_fund_count: z.int().nonnegative(),
  }),
]);

const keptMonthsSchema = z.array(
  z.object({
    ready: z.boolean(),
    month_start: z.iso.date().nullable(),
    currency: z.string().nullable(),
    designated_cents: z.int().nonnegative().nullable(),
    fee_cover_cents: z.int().nonnegative().nullable(),
    designated_gift_count: z.int().nonnegative().nullable(),
  }),
);

type PostedMonth = {
  month: string;
  currency: string;
  netCents: number;
  giftCount: number;
};

const adjustmentPageSchema = z.array(
  z.object({
    id: z.string().min(1),
    donation_id: z.string().min(1),
    status: z.string(),
    effective_values: z.record(z.string(), z.json()),
    created_at: z.string(),
  }),
);

function toErrorMessage(error: QueryError, fallback: string): string {
  return error?.message || fallback;
}

/** The UTC start of the month `offset` months from `now`'s month. */
function utcMonthStart(now: Date, offset = 0): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1),
  );
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

type NetGiftValues = {
  netCents: number;
  currency: string | null;
  settled: boolean;
};

type GivingTrendBuildResult = {
  trend: GivingTrend;
  revenueThisMonthCents: number;
  totalDonationsThisMonth: number;
};

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Net of refunds, never negative: a refund can only cancel its own gift. */
function netGiftValues(
  row: SettledGiftRow,
  adjustments: ContributionAdjustmentRecord[],
): NetGiftValues {
  const applied = adjustments
    .filter((adjustment) => adjustment.status === "applied")
    .sort(
      (left, right) =>
        new Date(left.createdAt).getTime() -
        new Date(right.createdAt).getTime(),
    );

  const { effective } = deriveEffectiveContribution({
    original: {
      amountCents: row.amount ?? 0,
      fundId: null,
      missionaryId: null,
      paymentStatus: row.status ?? "pending",
    },
    adjustments: applied,
  });

  if (normalizeSharedPaymentStatus(effective.paymentStatus) !== "completed") {
    return { netCents: 0, currency: row.currency, settled: false };
  }

  if (
    !Number.isSafeInteger(effective.amountCents) ||
    !Number.isSafeInteger(row.refund_amount ?? 0)
  ) {
    throw new TypeError("Settled giving requires safe integer cents.");
  }

  // The shared amount resolver has no currency field yet. Honor an explicit
  // persisted currency correction without inventing a conversion or write path.
  let currency = row.currency;

  for (const adjustment of applied) {
    const values = adjustment.effectiveValues;

    if (!("currency" in values) || values.currency === undefined) {
      continue;
    }

    if (!isStringOrNull(values.currency)) {
      throw new Error("A settled gift has an unreadable corrected currency.");
    }

    currency = values.currency;
  }

  return {
    netCents: Math.max(
      0,
      effective.amountCents - Math.max(0, row.refund_amount ?? 0),
    ),
    currency,
    settled: true,
  };
}

/**
 * Reads every gift candidate since `periodStartIso`, page by page. Any failed
 * page fails the whole read, so a capped list is never reported as complete.
 */
async function listSettledGifts(
  client: DashboardStatsClient,
  tenantId: string,
  periodStartIso: string,
): Promise<SettledGiftRow[]> {
  const rows: SettledGiftRow[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await client
      .from("donations")
      .select(
        "id, amount, refund_amount, currency, status, gift_date, created_at",
      )
      .eq("tenant_id", tenantId)
      .neq("intake_format", "line_based")
      .or(
        `gift_date.gte.${periodStartIso.slice(0, 10)},and(gift_date.is.null,created_at.gte.${periodStartIso})`,
      )
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) {
      throw new Error(toErrorMessage(error, "Failed to load settled giving."));
    }

    const parsed = giftPageSchema.safeParse(data);

    if (!parsed.success) {
      throw new Error("Failed to load settled giving.");
    }

    rows.push(...parsed.data);

    if (parsed.data.length < PAGE_SIZE) {
      return rows;
    }
  }
}

async function listPostedMonthsFromLines(
  client: DashboardStatsClient,
  dates: { dateFrom: string; dateTo: string },
): Promise<PostedMonth[]> {
  const lines = await loadPostedEffectiveLinesForStaff(client, dates);

  const byGift = new Map<
    string,
    { amount: number; currency: string; month: string }
  >();

  for (const line of lines) {
    const amount = Math.max(0, line.effective_amount_cents);
    const existing = byGift.get(line.posted_gift_id);

    if (existing) {
      existing.amount += amount;
    } else {
      byGift.set(line.posted_gift_id, {
        amount,
        currency: line.currency,
        month: line.gift_date.slice(0, 7),
      });
    }
  }

  return [...byGift.values()].flatMap((gift) =>
    gift.amount > 0
      ? [
          {
            month: gift.month,
            currency: gift.currency,
            netCents: gift.amount,
            giftCount: 1,
          },
        ]
      : [],
  );
}

async function listKeptPostedMonths(
  client: DashboardStatsClient,
  periodStartIso: string,
  currentMonthIso: string,
): Promise<PostedMonth[] | null> {
  const { data, error } = await client.rpc("staff_giving_months", {
    p_from_month: periodStartIso.slice(0, 10),
    p_to_month: currentMonthIso.slice(0, 10),
  });

  if (error) {
    throw new Error(toErrorMessage(error, "Failed to load settled giving."));
  }

  const parsed = keptMonthsSchema.safeParse(data);

  if (!parsed.success) {
    throw new Error("Failed to load settled giving.");
  }

  if (parsed.data.some((row) => !row.ready)) {
    return null;
  }

  return parsed.data.map((row) => {
    if (
      row.month_start === null ||
      row.currency === null ||
      row.designated_cents === null ||
      row.designated_gift_count === null
    ) {
      throw new Error("Failed to load settled giving.");
    }

    return {
      month: row.month_start.slice(0, 7),
      currency: row.currency,
      netCents: row.designated_cents,
      giftCount: row.designated_gift_count,
    };
  });
}

async function leaveOutDaysToCome(
  client: DashboardStatsClient,
  keptMonths: PostedMonth[],
  readKeptMonths: () => Promise<PostedMonth[] | null>,
  now: Date,
): Promise<PostedMonth[] | null> {
  const currentMonth = utcDay(now).slice(0, 7);

  if (
    !keptMonths.some(
      (kept) => kept.month === currentMonth && kept.giftCount > 0,
    )
  ) {
    return keptMonths;
  }

  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  const giftsToCome = await listPostedMonthsFromLines(client, {
    dateFrom: utcDay(new Date(Date.UTC(year, month, now.getUTCDate() + 1))),
    dateTo: utcDay(new Date(Date.UTC(year, month + 1, 0))),
  });

  if (giftsToCome.length === 0) {
    return keptMonths;
  }

  const keptWithGiftsToCome = await readKeptMonths();

  if (!keptWithGiftsToCome) {
    return null;
  }

  return keptWithGiftsToCome.map((kept) => {
    const own = giftsToCome.filter(
      (gift) => gift.month === kept.month && gift.currency === kept.currency,
    );

    const cents = own.reduce((total, gift) => total + gift.netCents, 0);

    return {
      ...kept,
      netCents: Math.max(0, kept.netCents - cents),
      giftCount: Math.max(0, kept.giftCount - own.length),
    };
  });
}

async function loadHomeCounts(client: DashboardStatsClient, tenantId: string) {
  const { data, error } = await client.rpc("staff_home_counts", {
    p_tenant_id: tenantId,
  });

  if (error) {
    throw new Error(toErrorMessage(error, "Failed to count records."));
  }

  const parsed = homeCountsSchema.safeParse(data);

  if (!parsed.success) {
    throw new Error("Failed to count records.");
  }

  return parsed.data[0];
}

/** An unavailable correction page must never look like no corrections. */
async function listAppliedAdjustments(
  client: DashboardStatsClient,
  tenantId: string,
  donationIds: string[],
): Promise<Map<string, ContributionAdjustmentRecord[]>> {
  const byDonationId = new Map<string, ContributionAdjustmentRecord[]>();
  const uniqueIds = [...new Set(donationIds)];

  for (let start = 0; start < uniqueIds.length; start += ADJUSTMENT_ID_CHUNK) {
    const ids = uniqueIds.slice(start, start + ADJUSTMENT_ID_CHUNK);

    for (let from = 0; ;) {
      const { data, error } = await client
        .from("contribution_adjustments")
        .select("id, donation_id, status, effective_values, created_at")
        .eq("tenant_id", tenantId)
        .eq("status", "applied")
        .in("donation_id", ids)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (error) {
        throw new Error(
          toErrorMessage(error, "Failed to load contribution corrections."),
        );
      }

      const parsed = adjustmentPageSchema.safeParse(data);

      if (!parsed.success) {
        throw new Error("Failed to load contribution corrections.");
      }

      const page = parsed.data;

      for (const row of page) {
        const adjustments = byDonationId.get(row.donation_id) ?? [];
        adjustments.push(mapContributionAdjustmentRow(row));
        byDonationId.set(row.donation_id, adjustments);
      }

      if (page.length === 0) {
        break;
      }

      // Use the actual length so a server cap below PAGE_SIZE cannot skip rows.
      from += page.length;
    }
  }

  return byDonationId;
}

function buildGivingTrend(
  rows: SettledGiftRow[],
  adjustmentsByDonationId: Map<string, ContributionAdjustmentRecord[]>,
  postedMonths: PostedMonth[],
  now: Date,
): GivingTrendBuildResult {
  const keys = Array.from(
    { length: GIVING_TREND_FULL_MONTHS + 1 },
    (_, index) =>
      utcMonthStart(now, index - GIVING_TREND_FULL_MONTHS)
        .toISOString()
        .slice(0, 7),
  );

  const currentKey =
    keys.at(-1) ?? utcMonthStart(now, 0).toISOString().slice(0, 7);

  const buckets = new Map(
    keys.map((key) => [key, { giftCount: 0, netCents: 0 }]),
  );

  const currencies = new Set<string>();

  for (const row of rows) {
    const effective = netGiftValues(
      row,
      adjustmentsByDonationId.get(row.id) ?? [],
    );

    if (!effective.settled) {
      continue;
    }

    const giftDate = new Date(row.gift_date || row.created_at || "");

    if (Number.isNaN(giftDate.getTime())) {
      throw new TypeError("A settled gift has an unreadable gift date.");
    }

    if (row.gift_date && utcDay(giftDate) > utcDay(now)) {
      continue;
    }

    // Clock skew can stamp a gift after now; it still belongs to this month,
    // as it does in "Net giving this month".
    const key =
      !row.gift_date && giftDate > now
        ? currentKey
        : giftDate.toISOString().slice(0, 7);

    const bucket = buckets.get(key);

    if (!bucket) {
      continue;
    }

    bucket.giftCount += 1;
    bucket.netCents += effective.netCents;

    if (!Number.isSafeInteger(bucket.netCents)) {
      throw new TypeError("Settled giving requires safe integer cents.");
    }

    currencies.add(
      (effective.currency ?? "").trim().toUpperCase() || UNKNOWN_CURRENCY,
    );
  }

  for (const posted of postedMonths) {
    const bucket = buckets.get(posted.month);

    if (!bucket) {
      continue;
    }

    bucket.giftCount += posted.giftCount;
    bucket.netCents += posted.netCents;

    if (
      !Number.isSafeInteger(bucket.netCents) ||
      !Number.isSafeInteger(bucket.giftCount)
    ) {
      throw new TypeError("Settled giving requires safe integer cents.");
    }

    if (posted.netCents > 0) {
      currencies.add(posted.currency.trim().toUpperCase() || UNKNOWN_CURRENCY);
    }
  }

  const sortedCurrencies = [...currencies].sort();
  const firstCurrency = sortedCurrencies[0];

  const currency =
    sortedCurrencies.length === 1 &&
    firstCurrency !== undefined &&
    firstCurrency !== UNKNOWN_CURRENCY
      ? firstCurrency
      : null;

  // With no gifts every month is a true zero; otherwise amounts are only
  // added up when they share one known currency.
  const canTotal = sortedCurrencies.length === 0 || currency !== null;

  const currentBucket = buckets.get(currentKey) ?? {
    giftCount: 0,
    netCents: 0,
  };

  return {
    revenueThisMonthCents: currentBucket.netCents,
    totalDonationsThisMonth: currentBucket.giftCount,
    trend: {
      periodStart: utcMonthStart(now, -GIVING_TREND_FULL_MONTHS).toISOString(),
      asOf: now.toISOString(),
      currency,
      currencies: sortedCurrencies,
      months: keys.map((key) => {
        const bucket = buckets.get(key) ?? { giftCount: 0, netCents: 0 };

        return {
          month: key,
          soFar: key === currentKey,
          giftCount: bucket.giftCount,
          netCents: canTotal ? bucket.netCents : null,
        };
      }),
    },
  };
}

export async function getDashboardStats(
  client: DashboardStatsClient,
  tenantId: string,
): Promise<DashboardStats> {
  const now = new Date();

  // One read serves the trend and "Net giving this month", so they agree.
  const trendStartIso = utcMonthStart(
    now,
    -GIVING_TREND_FULL_MONTHS,
  ).toISOString();

  const readKeptMonths = () =>
    listKeptPostedMonths(
      client,
      trendStartIso,
      utcMonthStart(now, 0).toISOString(),
    );

  const [counts, settledGifts, keptMonths] = await Promise.all([
    loadHomeCounts(client, tenantId),
    listSettledGifts(client, tenantId, trendStartIso),
    readKeptMonths(),
  ]);

  const listPostedMonthsToToday = async () => {
    const keptToToday =
      keptMonths &&
      (await leaveOutDaysToCome(client, keptMonths, readKeptMonths, now));

    return (
      keptToToday ??
      (await listPostedMonthsFromLines(client, {
        dateFrom: trendStartIso.slice(0, 10),
        dateTo: utcDay(now),
      }))
    );
  };

  const [postedMonths, adjustments] = await Promise.all([
    listPostedMonthsToToday(),
    listAppliedAdjustments(
      client,
      tenantId,
      settledGifts.map((row) => row.id),
    ),
  ]);

  const { trend, revenueThisMonthCents, totalDonationsThisMonth } =
    buildGivingTrend(settledGifts, adjustments, postedMonths, now);

  return {
    crmRecordCount: counts.crm_record_count,
    totalMissionaries: counts.missionary_count,
    totalDonationsThisMonth,
    revenueThisMonthCents,
    activeFundsCount: counts.active_fund_count,
    givingTrend: trend,
  };
}
