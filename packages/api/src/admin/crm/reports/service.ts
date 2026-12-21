import { z } from "zod";

import {
  CRM_LOOKUP_CHUNK_SIZE,
  loadCrmMissionaryLabels,
} from "../member-labels";
import {
  summarizeReportCurrencies,
  summarizeRowCurrencies,
} from "./currency-policy";
import { reportGroupRevision } from "./report-revision";
import { effectiveLegacyGift } from "../../../shared/effective-legacy-gifts";
import {
  effectiveGiftCurrency,
  lineCurrency,
} from "../../../shared/gift-currency";
import { ApiHttpError } from "../../../shared/http-errors";
import {
  loadPostedGiftAnonymityForStaff,
  readPostedStaffGiftsNewestFirst,
} from "../../../shared/line-based-gifts";
import { mapContributionAdjustmentRow } from "../../contribution-shared/effective-values";
import type { ContributionAdjustmentRecord } from "../../contribution-shared/effective-values";
import type { PostedEffectiveLineForStaff } from "../../../shared/line-based-gifts";

import type { CrmReportAudience } from "./export-projection";
import type { AdminCrmReportParams } from "./query";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  AdminCrmReportCompleteness,
  AdminCrmReportResponse,
  CrmReportRow,
} from "@asym/database/types";

/**
 * PostgREST answers at most `max_rows` (1,000, supabase/config.toml) rows per
 * request whatever `.limit()` asks for, so the report reads in pages.
 */
const REPORT_PAGE_SIZE = 1000;

/**
 * Upper bound on gifts one report reads. Past it the totals are flagged
 * incomplete rather than presented as the whole period.
 */
export const CRM_REPORT_DONATION_LIMIT = 50_000;

const POSTED_REPORT_READ_ATTEMPTS = 4;

/** Donation ids per adjustments request, keeping the request URL short. */

interface DonationRow {
  id: string;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number | string | null;
  refund_amount: number | string | null;
  status: string | null;
  currency?: string | null;
  is_anonymous?: boolean | null;
  gift_date?: string | null;
  created_at: string | null;
}

interface DonorRow {
  giving_preferences?: unknown;
  id: string;
  name: string | null;
  organization: string | null;
  status: string | null;
}

interface LabelRow {
  id: string;
  name?: string | null;
}

interface FundLabelRow extends LabelRow {
  fund_kind?: string | null;
  restriction_class?: string | null;
  system_purpose?: string | null;
}

export function isOrganizationFund(
  fund: Pick<FundLabelRow, "fund_kind" | "system_purpose"> | null | undefined,
): boolean {
  return (
    fund?.fund_kind === "organization" &&
    (fund.system_purpose === null || fund.system_purpose === undefined)
  );
}

/** One designation of a settled gift, net of refunds, after corrections. */
interface ReportGiftLine {
  amountCents: number;
  fundId: string | null;
  missionaryId: string | null;
  currency: string | null;
}

/** A settled gift as the report counts it. */
interface ReportGift {
  id: string;
  donorId: string | null;
  createdAt: string | null;
  netAmountCents: number;
  isAnonymous?: boolean;
  lines: ReportGiftLine[];
}

function assertNoError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) {
    throw new ApiHttpError(500, error.message ?? fallback);
  }
}

function uniq(values: (string | null | undefined)[]) {
  return [
    ...new Set(values.filter((value): value is string => Boolean(value))),
  ];
}

function matchesSearch(label: string, search: string | null) {
  return !search || label.toLowerCase().includes(search.toLowerCase());
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The day after a calendar date, for an exclusive upper bound. */
function nextDay(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, day + 1))
    .toISOString()
    .slice(0, 10);
}

/**
 * The period as a PostgREST or filter on the canonical gift date
 * (gift_date), with the row's creation time only for a gift that has no
 * gift date. A calendar-date bound compares with gift_date directly; an
 * instant compares by its UTC date.
 */
export function giftDatePeriodFilter(
  dateFrom: string | null,
  dateTo: string | null,
): string | null {
  if (!dateFrom && !dateTo) {
    return null;
  }

  const giftTerms: string[] = [];
  const createdTerms: string[] = [];

  if (dateFrom) {
    giftTerms.push(`gift_date.gte.${dateFrom.slice(0, 10)}`);
    createdTerms.push(`created_at.gte.${dateFrom}`);
  }

  if (dateTo) {
    giftTerms.push(`gift_date.lte.${dateTo.slice(0, 10)}`);
    createdTerms.push(
      DATE_ONLY.test(dateTo)
        ? `created_at.lt.${nextDay(dateTo)}`
        : `created_at.lte.${dateTo}`,
    );
  }

  return `and(${giftTerms.join(",")}),and(gift_date.is.null,${createdTerms.join(",")})`;
}

async function fetchDonations(
  sessionClient: RequestSessionClient,
  tenantId: string,
  params: AdminCrmReportParams,
  maxDonations: number,
): Promise<{ donations: DonationRow[]; complete: boolean }> {
  const donations: DonationRow[] = [];
  // Read one row past the limit so a full period is told apart from a cut one.
  const wanted = maxDonations + 1;

  while (donations.length < wanted) {
    const from = donations.length;
    const to = Math.min(from + REPORT_PAGE_SIZE, wanted) - 1;

    let query = sessionClient
      .from("donations")
      .select(
        "id, donor_id, missionary_id, fund_id, amount, refund_amount, status, currency, is_anonymous, gift_date, created_at",
      )
      .eq("tenant_id", tenantId)
      .neq("intake_format", "line_based");

    const period = giftDatePeriodFilter(
      params.filters.dateFrom,
      params.filters.dateTo,
    );

    if (period) {
      query = query.or(period);
    }

    const { data, error } = await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    assertNoError(error, "Failed to load CRM report donations.");

    const page = data ?? [];
    donations.push(...page);

    // Stop on an empty page, not a short one: a server cap below the page
    // size would otherwise end the read early and look complete.
    if (page.length === 0) {
      break;
    }
  }

  const complete = donations.length <= maxDonations;

  return {
    complete,
    donations: complete ? donations : donations.slice(0, maxDonations),
  };
}

async function fetchAppliedAdjustments(
  sessionClient: RequestSessionClient,
  tenantId: string,
  donationIds: string[],
): Promise<Map<string, ContributionAdjustmentRecord[]>> {
  const byDonationId = new Map<string, ContributionAdjustmentRecord[]>();

  for (
    let start = 0;
    start < donationIds.length;
    start += CRM_LOOKUP_CHUNK_SIZE
  ) {
    const ids = donationIds.slice(start, start + CRM_LOOKUP_CHUNK_SIZE);

    for (let from = 0; ; from += REPORT_PAGE_SIZE) {
      const { data, error } = await sessionClient
        .from("contribution_adjustments")
        .select("id, donation_id, status, effective_values, created_at")
        .eq("tenant_id", tenantId)
        .eq("status", "applied")
        .in("donation_id", ids)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + REPORT_PAGE_SIZE - 1);

      assertNoError(error, "Failed to load contribution corrections.");

      const page = data ?? [];

      for (const row of page) {
        const donationId = row.donation_id ?? "";
        const existing = byDonationId.get(donationId) ?? [];
        existing.push(mapContributionAdjustmentRow({ ...row }));
        byDonationId.set(donationId, existing);
      }

      if (page.length === 0) {
        break;
      }
    }
  }

  return byDonationId;
}

async function loadReportLabels<T>(
  ids: string[],
  read: (chunk: string[]) => Promise<Map<string, T>>,
) {
  const labels = new Map<string, T>();

  for (let start = 0; start < ids.length; start += CRM_LOOKUP_CHUNK_SIZE) {
    for (const [id, row] of await read(
      ids.slice(start, start + CRM_LOOKUP_CHUNK_SIZE),
    )) {
      labels.set(id, row);
    }
  }

  return labels;
}

async function fetchFundLabels(
  sessionClient: RequestSessionClient,
  tenantId: string,
  ids: string[],
): Promise<Map<string, FundLabelRow>> {
  if (ids.length === 0) {
    return new Map();
  }

  const { data, error } = await sessionClient
    .from("funds")
    .select("id, name, fund_kind, restriction_class, system_purpose")
    .eq("tenant_id", tenantId)
    .in("id", ids);

  assertNoError(error, "Failed to load fund labels.");

  return new Map((data ?? []).map((row) => [row.id, row]));
}

function canonicalGiftAt(
  giftDate: string | null | undefined,
  createdAt: string | null,
): string | null {
  const trimmed = giftDate?.trim();

  if (trimmed) {
    return DATE_ONLY.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed;
  }

  return createdAt;
}

async function fetchDonors(
  sessionClient: RequestSessionClient,
  tenantId: string,
  ids: string[],
  exporting: boolean,
): Promise<Map<string, DonorRow>> {
  if (ids.length === 0) {
    return new Map();
  }

  const donors = sessionClient.from("donors");

  const query = exporting
    ? donors.select("id, name, organization, status, giving_preferences")
    : donors.select("id, name, organization, status");

  const { data, error } = await query.eq("tenant_id", tenantId).in("id", ids);
  assertNoError(error, "Failed to load donor labels.");

  return new Map((data ?? []).map((row) => [row.id, row]));
}

/**
 * Turns raw donations into the gifts the report counts: approved corrections
 * applied to the amount, status and designation (ADR-CD-004), refunds
 * subtracted, and anything not settled or with no money kept left out.
 */
function toReportGifts(
  donations: DonationRow[],
  adjustmentsByDonationId: Map<string, ContributionAdjustmentRecord[]>,
): ReportGift[] {
  const gifts: ReportGift[] = [];

  for (const donation of donations) {
    const donationAdjustments = adjustmentsByDonationId.get(donation.id) ?? [];
    const gift = effectiveLegacyGift(donation, donationAdjustments);

    if (!gift.settled || gift.netAmountCents <= 0) {
      continue;
    }

    const currency = effectiveGiftCurrency(
      donation.currency,
      donationAdjustments,
    );

    gifts.push({
      createdAt: canonicalGiftAt(donation.gift_date, donation.created_at),
      donorId: donation.donor_id,
      id: donation.id,
      isAnonymous: donation.is_anonymous === true,
      lines: gift.lines.map((line) => ({
        amountCents: line.amountCents,
        currency,
        fundId: line.fundId,
        missionaryId: line.missionaryId,
      })),
      netAmountCents: gift.netAmountCents,
    });
  }

  return gifts;
}

export interface ReportGiftSets {
  byRow: Map<string, Set<string>>;
  posted: Set<string>;
}

interface ReportAggregate {
  rows: CrmReportRow[];
  giftIdsByRow: Map<string, Set<string>>;
  /** Distinct donors across the visible rows (anonymous gifts left out). */
  distinctDonorCount: number;
  /** Distinct gifts across the visible rows (a split gift counts once). */
  distinctGiftCount: number;
}

function aggregateGifts(input: {
  gifts: ReportGift[];
  /** Groups per designation line, or per gift when omitted. */
  getLineGroupId?: (line: ReportGiftLine) => string | null;
  includeLine?: (line: ReportGiftLine) => boolean;
  getLineMetadata?: (id: string | null) => CrmReportRow["metadata"];
  getGiftGroupId?: (gift: ReportGift) => string | null;
  getLabel: (id: string | null) => string;
  getStatus?: (id: string | null) => string | null;
  search: string | null;
}): ReportAggregate {
  type Accumulator = CrmReportRow & {
    currencies: Set<string>;
    hasUnknownCurrency: boolean;
    donorIds: Set<string>;
    giftIds: Set<string>;
  };

  const rows = new Map<string, Accumulator>();

  const add = (
    gift: ReportGift,
    rawGroupId: string | null,
    cents: number,
    lineCurrencies: (string | null)[],
  ) => {
    const groupId = rawGroupId ?? "unassigned";
    const id = groupId === "unassigned" ? null : groupId;

    const row = rows.get(groupId) ?? {
      amountCents: 0,
      currencies: new Set<string>(),
      hasUnknownCurrency: false,
      donorCount: 0,
      donorIds: new Set<string>(),
      giftCount: 0,
      giftIds: new Set<string>(),
      id: groupId,
      label: input.getLabel(id),
      lastGiftAt: null,
      metadata: input.getLineMetadata?.(id) ?? {},
      status: input.getStatus?.(id) ?? null,
    };

    row.amountCents += cents;

    if (lineCurrencies.length === 0) {
      row.hasUnknownCurrency = true;
    } else {
      for (const currency of lineCurrencies) {
        if (currency) {
          row.currencies.add(currency);
        } else {
          row.hasUnknownCurrency = true;
        }
      }
    }

    row.giftIds.add(gift.id);

    if (gift.donorId) {
      row.donorIds.add(gift.donorId);
    }

    if (
      gift.createdAt &&
      (!row.lastGiftAt ||
        new Date(gift.createdAt).getTime() > new Date(row.lastGiftAt).getTime())
    ) {
      row.lastGiftAt = gift.createdAt;
    }

    row.giftCount = row.giftIds.size;
    row.donorCount = row.donorIds.size;
    rows.set(groupId, row);
  };

  for (const gift of input.gifts) {
    if (input.getLineGroupId) {
      for (const line of gift.lines) {
        if (line.amountCents <= 0) {
          continue;
        }

        if (input.includeLine && !input.includeLine(line)) {
          continue;
        }

        add(gift, input.getLineGroupId(line), line.amountCents, [
          line.currency,
        ]);
      }
    } else {
      const activeLines = gift.lines.filter((line) => line.amountCents > 0);

      const giftCurrencies = (
        activeLines.length > 0 ? activeLines : gift.lines
      ).map((line) => line.currency);

      add(
        gift,
        input.getGiftGroupId?.(gift) ?? null,
        gift.netAmountCents,
        giftCurrencies,
      );
    }
  }

  const visible = [...rows.values()].filter((row) =>
    matchesSearch(row.label, input.search),
  );

  const donorIds = new Set(visible.flatMap((row) => [...row.donorIds]));
  const giftIds = new Set(visible.flatMap((row) => [...row.giftIds]));

  return {
    distinctDonorCount: donorIds.size,
    distinctGiftCount: giftIds.size,
    giftIdsByRow: new Map(visible.map((row) => [row.id, row.giftIds])),
    rows: visible
      .map(
        ({
          currencies,
          hasUnknownCurrency,
          donorIds: _donorIds,
          giftIds: _giftIds,
          ...row
        }) => ({
          ...row,
          metadata: {
            ...row.metadata,
            ...summarizeRowCurrencies(currencies, hasUnknownCurrency),
          },
        }),
      )
      .sort((left, right) => right.amountCents - left.amountCents),
  };
}

async function buildSyncFailureRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
  params: AdminCrmReportParams,
): Promise<CrmReportRow[]> {
  const linksResult = await sessionClient
    .from("donation_crm_links")
    .select("id, link_status, updated_at")
    .eq("tenant_id", tenantId)
    .eq("scope", "parent")
    .in("link_status", ["queued", "failed"])
    .limit(250);

  assertNoError(linksResult.error, "Failed to load leftover CRM gift links.");

  const linkRows = (linksResult.data ?? []).map((row) => ({
    amountCents: 0,
    donorCount: 0,
    giftCount: 0,
    id: row.id,
    label: "Donation CRM link requires reconciliation",
    lastGiftAt: row.updated_at,
    metadata: { source: "donation_crm_links" },
    status: row.link_status,
  }));

  return linkRows.filter((row) =>
    matchesSearch(row.label, params.filters.search),
  );
}

interface ReportInput {
  sessionClient: RequestSessionClient;
  tenantId: string;
  params: AdminCrmReportParams;
  /** Read bound; defaults to {@link CRM_REPORT_DONATION_LIMIT}. */
  maxDonations?: number;
  viewerAudience?: CrmReportAudience;
}

const anonymousPreferenceSchema = z.object({
  defaultAnonymousToPublic: z.boolean().catch(false),
  defaultAnonymousToRecipient: z.boolean().catch(false),
});

function donorHasAnonymousPreference(donor: DonorRow | undefined): boolean {
  const parsed = anonymousPreferenceSchema.safeParse(donor?.giving_preferences);

  return (
    parsed.success &&
    (parsed.data.defaultAnonymousToPublic ||
      parsed.data.defaultAnonymousToRecipient)
  );
}

export function buildReportResponse(
  params: AdminCrmReportParams,
  rows: CrmReportRow[],
  aggregate?: {
    completeness: AdminCrmReportCompleteness;
    distinctDonorCount: number;
    distinctGiftCount: number;
  },
): AdminCrmReportResponse {
  const currencySummary = summarizeReportCurrencies(params.slice, rows);

  return {
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    completeness: aggregate?.completeness ?? {
      complete: true,
      donationLimit: null,
      includedGiftCount: rows.reduce((sum, row) => sum + row.giftCount, 0),
    },
    filters: params.filters,
    rows,
    slice: params.slice,
    totals: {
      amountCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
      currency: currencySummary.currency,
      currencies: currencySummary.currencies,
      hasMixedCurrencies: currencySummary.hasMixedCurrencies,
      hasUnknownCurrency: currencySummary.hasUnknownCurrency,
      // Row counts overlap (one donor gives to several funds, one gift splits
      // across funds), so gift reports pass distinct people and gifts. The
      // row sum is only a fallback for rows that cannot overlap.
      donorCount:
        aggregate?.distinctDonorCount ??
        rows.reduce((sum, row) => sum + row.donorCount, 0),
      giftCount:
        aggregate?.distinctGiftCount ??
        rows.reduce((sum, row) => sum + row.giftCount, 0),
      rowCount: rows.length,
    },
  };
}

async function fetchPostedGiftAnonymity(
  sessionClient: RequestSessionClient,
  postedGiftIds: string[],
  strict: boolean,
): Promise<Map<string, boolean>> {
  let result: Map<string, boolean>;

  try {
    result = await loadPostedGiftAnonymityForStaff(
      sessionClient,
      postedGiftIds,
    );
  } catch (error) {
    throw new ApiHttpError(
      500,
      error instanceof Error && error.message
        ? error.message
        : "Failed to load posted gift anonymity flags.",
    );
  }

  if (strict && postedGiftIds.some((id) => !result.has(id))) {
    throw new ApiHttpError(
      500,
      "A posted gift anonymity record could not be resolved for export.",
    );
  }

  return result;
}

function postedReportGift(lines: PostedEffectiveLineForStaff[]): ReportGift {
  const [first] = lines;

  if (first === undefined) {
    throw new ApiHttpError(500, "A posted gift was read without lines.");
  }

  const giftLines = lines.map((line) => ({
    amountCents: Math.max(0, line.effective_amount_cents),
    currency: lineCurrency(line.currency),
    fundId: line.fund_id,
    missionaryId: line.missionary_id,
  }));

  return {
    id: first.posted_gift_id,
    donorId: first.donor_id,
    createdAt: `${first.gift_date}T00:00:00.000Z`,
    netAmountCents: giftLines.reduce((sum, line) => sum + line.amountCents, 0),
    lines: giftLines,
  };
}

async function readPostedReportGiftsOnce(
  sessionClient: RequestSessionClient,
  params: AdminCrmReportParams,
  maxGifts: number,
): Promise<ReportGift[]> {
  const gifts: ReportGift[] = [];

  for await (const lines of readPostedStaffGiftsNewestFirst(sessionClient, {
    dateFrom: params.filters.dateFrom?.slice(0, 10) ?? null,
    dateTo: params.filters.dateTo?.slice(0, 10) ?? null,
  })) {
    const gift = postedReportGift(lines);

    if (gift.netAmountCents > 0) {
      gifts.push(gift);
    }

    if (gifts.length > maxGifts) {
      break;
    }
  }

  return gifts;
}

function samePostedReportGifts(left: ReportGift[], right: ReportGift[]) {
  return (
    left.length === right.length &&
    left.every((gift, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        gift.id === other.id &&
        gift.donorId === other.donorId &&
        gift.createdAt === other.createdAt &&
        gift.netAmountCents === other.netAmountCents &&
        gift.lines.length === other.lines.length &&
        gift.lines.every((line, lineIndex) => {
          const otherLine = other.lines[lineIndex];

          return (
            otherLine !== undefined &&
            line.amountCents === otherLine.amountCents &&
            line.currency === otherLine.currency &&
            line.fundId === otherLine.fundId &&
            line.missionaryId === otherLine.missionaryId
          );
        })
      );
    })
  );
}

async function fetchPostedReportGifts(
  sessionClient: RequestSessionClient,
  params: AdminCrmReportParams,
  maxGifts: number,
): Promise<ReportGift[]> {
  let previous = await readPostedReportGiftsOnce(
    sessionClient,
    params,
    maxGifts,
  );

  for (let attempt = 1; attempt < POSTED_REPORT_READ_ATTEMPTS; attempt += 1) {
    const next = await readPostedReportGiftsOnce(
      sessionClient,
      params,
      maxGifts,
    );

    if (samePostedReportGifts(previous, next)) {
      return next;
    }

    previous = next;
  }

  throw new ApiHttpError(
    503,
    "Giving changed while this report was read. Try again.",
  );
}

function postedGiftsInReportOrder(gifts: ReportGift[]): ReportGift[] {
  return [...gifts].sort((left, right) => {
    const leftDate = left.createdAt ?? "";
    const rightDate = right.createdAt ?? "";

    if (leftDate !== rightDate) {
      return leftDate < rightDate ? 1 : -1;
    }

    if (left.id === right.id) {
      return 0;
    }

    return left.id < right.id ? -1 : 1;
  });
}

async function buildReport(
  input: ReportInput,
  anonymousDonors?: Set<string>,
  giftSets?: ReportGiftSets,
): Promise<AdminCrmReportResponse> {
  if (input.params.slice === "sync-failures") {
    const rows = await buildSyncFailureRows(
      input.sessionClient,
      input.tenantId,
      input.params,
    );

    return buildReportResponse(input.params, rows);
  }

  const donationLimit = input.maxDonations ?? CRM_REPORT_DONATION_LIMIT;

  const [{ complete: legacyComplete, donations }, allPostedGifts] =
    await Promise.all([
      fetchDonations(
        input.sessionClient,
        input.tenantId,
        input.params,
        donationLimit,
      ),
      fetchPostedReportGifts(input.sessionClient, input.params, donationLimit),
    ]);

  const adjustments = await fetchAppliedAdjustments(
    input.sessionClient,
    input.tenantId,
    donations.map((donation) => donation.id),
  );

  const remainingLimit = Math.max(0, donationLimit - donations.length);

  const postedGifts = postedGiftsInReportOrder(
    allPostedGifts.slice(0, remainingLimit),
  );

  for (const gift of postedGifts) {
    giftSets?.posted.add(gift.id);
  }

  const complete = legacyComplete && allPostedGifts.length <= remainingLimit;
  const gifts = [...toReportGifts(donations, adjustments), ...postedGifts];

  const completeness: AdminCrmReportCompleteness = {
    complete,
    donationLimit,
    includedGiftCount: donations.length + postedGifts.length,
  };

  const respond = (aggregate: ReportAggregate) => {
    for (const [rowId, ids] of aggregate.giftIdsByRow) {
      giftSets?.byRow.set(rowId, ids);
    }

    return buildReportResponse(input.params, aggregate.rows, {
      completeness,
      distinctDonorCount: aggregate.distinctDonorCount,
      distinctGiftCount: aggregate.distinctGiftCount,
    });
  };

  const lines = gifts.flatMap((gift) => gift.lines);

  function recordLookupCompleteness(
    ids: string[],
    labels: ReadonlyMap<string, unknown>,
  ) {
    if (ids.every((id) => labels.has(id))) {
      return;
    }

    if (anonymousDonors) {
      throw new ApiHttpError(
        500,
        "A report reference could not be resolved for export.",
      );
    }

    completeness.complete = false;
  }

  if (input.params.slice === "funds") {
    const ids = uniq(lines.map((line) => line.fundId));

    const labels = await loadReportLabels(ids, (chunk) =>
      fetchFundLabels(input.sessionClient, input.tenantId, chunk),
    );

    recordLookupCompleteness(ids, labels);
    const organizationOnly = input.params.filters.fundKind === "organization";

    return respond(
      aggregateGifts({
        getLabel: (id) =>
          id ? (labels.get(id)?.name ?? "Unnamed fund") : "Unassigned fund",
        getLineGroupId: (line) => line.fundId,
        getLineMetadata: (id) => {
          const fund = id ? labels.get(id) : undefined;

          return isOrganizationFund(fund)
            ? {
                fundKind: "organization",
                restrictionClass: fund?.restriction_class ?? null,
              }
            : {};
        },
        includeLine: organizationOnly
          ? (line) =>
              line.fundId !== null &&
              isOrganizationFund(labels.get(line.fundId))
          : undefined,
        gifts,
        search: input.params.filters.search,
      }),
    );
  }

  if (input.params.slice === "missionaries") {
    const ids = uniq(lines.map((line) => line.missionaryId));

    const labels = await loadCrmMissionaryLabels(
      input.sessionClient,
      input.tenantId,
      ids,
    );

    recordLookupCompleteness(ids, labels);

    return respond(
      aggregateGifts({
        getLabel: (id) =>
          id ? (labels.get(id) ?? "Unassigned") : "Unassigned missionary",
        getLineGroupId: (line) => line.missionaryId,
        gifts,
        search: input.params.filters.search,
      }),
    );
  }

  const ids = uniq(gifts.map((gift) => gift.donorId));

  const donors = await loadReportLabels(ids, (chunk) =>
    fetchDonors(input.sessionClient, input.tenantId, chunk, true),
  );

  recordLookupCompleteness(ids, donors);
  const postedGiftIds = uniq(postedGifts.map((gift) => gift.id));
  const postedGiftIdSet = new Set(postedGiftIds);
  let visibleGifts = gifts;

  if (anonymousDonors) {
    const postedAnonymity = await fetchPostedGiftAnonymity(
      input.sessionClient,
      postedGiftIds,
      true,
    );

    for (const gift of gifts) {
      const isPosted = postedGiftIdSet.has(gift.id);

      const isGiftAnonymous = isPosted
        ? postedAnonymity.get(gift.id) !== false
        : gift.isAnonymous === true;

      if (gift.donorId && isGiftAnonymous) {
        anonymousDonors.add(gift.donorId);
      }
    }

    for (const donor of donors.values()) {
      if (donorHasAnonymousPreference(donor)) {
        anonymousDonors.add(donor.id);
      }
    }
  } else if ((input.viewerAudience ?? "identity_restricted") !== "finance") {
    const postedAnonymity = await fetchPostedGiftAnonymity(
      input.sessionClient,
      postedGiftIds,
      false,
    );

    visibleGifts = gifts.map((gift) => {
      if (!gift.donorId) {
        return gift;
      }

      const isPosted = postedGiftIdSet.has(gift.id);

      const isHidden = isPosted
        ? postedAnonymity.get(gift.id) !== false
        : gift.isAnonymous === true ||
          donorHasAnonymousPreference(donors.get(gift.donorId));

      return isHidden ? { ...gift, donorId: null } : gift;
    });
  }

  return respond(
    aggregateGifts({
      getGiftGroupId: (gift) => gift.donorId,
      getLabel: (id) => {
        if (!id) {
          return "Anonymous donor";
        }

        const donor = donors.get(id);

        return donor?.name ?? donor?.organization ?? "Unnamed donor";
      },
      getStatus: (id) => (id ? (donors.get(id)?.status ?? null) : null),
      gifts: visibleGifts,
      search: anonymousDonors ? null : input.params.filters.search,
    }),
  );
}

export function buildAdminCrmReport(input: ReportInput) {
  return buildReport(input);
}

export async function buildAdminCrmReportGiftSets(input: ReportInput) {
  const giftSets: ReportGiftSets = { byRow: new Map(), posted: new Set() };
  const report = await buildReport(input, undefined, giftSets);

  return { giftSets, report };
}

export async function buildAdminCrmExportGroups(input: ReportInput) {
  const anonymousDonors = new Set<string>();
  const report = await buildReport(input, anonymousDonors);

  return {
    slice: report.slice,
    search: report.slice === "donors" ? input.params.filters.search : null,
    rows: report.rows.map((row) => {
      const anonymous = anonymousDonors.has(row.id);
      const groupId = `${report.slice}:${row.id}`;

      return {
        anonymous,
        revision: reportGroupRevision({
          tenantId: input.tenantId,
          slice: report.slice,
          groupId,
          row,
          completeness: report.completeness,
          anonymous,
        }),
        tenant_id: input.tenantId,
        groupId,
        completeness: report.completeness,
        row,
      };
    }),
  };
}
