import { z } from "zod";

import {
  LINKED_LOGIN_MATCH_CAP,
  donorIdsLinkedToMatchingLogins,
} from "./linked-login-search";
import { buildContributionGridRow } from "./model";
import type { ContributionGridRow } from "./model";
import { encodeContributionCursor } from "./query";
import type { AdminContributionsParams, ContributionSortField } from "./query";
import { SETTLED_DONATION_STATUSES } from "../../reads/settled-donation-statuses";
import { ApiHttpError } from "../../shared/http-errors";
import { COUNTED_INTAKE_FILTER } from "../../shared/line-based-gifts";
import { linkedLoginsByParty } from "../../shared/queries";
import {
  likeContainsPattern,
  postgrestQuoted,
} from "../shared/postgrest-filter-values";
import {
  CONTRIBUTION_GIVER_COLUMNS,
  contributionGiverFromColumns,
} from "../contribution-shared/giver-visibility";
import type { ContributionGiverColumns } from "../contribution-shared/giver-visibility";
import { loadStaffReceiptDeliveryStates } from "../contribution-shared/receipt-delivery-state";
import type { StaffReceiptDeliveryAnswer } from "../contribution-shared/receipt-delivery-state";
import { projectCurrentReceiptFields } from "../contribution-shared/row-contract";
import {
  applyEffectiveContributionToDonation,
  loadSharedContributionRowInputs,
} from "../contribution-shared/row-inputs";
import {
  loadCrmMemberDirectory,
  loadCrmMissionaryLabels,
} from "../crm/member-labels";

import type {
  AdminContributionsListResponse,
  AdminContributionsSummary,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { SupabaseColumn } from "../shared/supabase-filter-builder";
import type { Database, Tables } from "@asym/database/types";

type SessionReader = RequestSessionClient;

export { staffReceiptDeliveryStatesArgs } from "../contribution-shared/receipt-delivery-state";

function withCurrentReceipt(
  row: ContributionGridRow,
  current: StaffReceiptDeliveryAnswer | undefined,
): ContributionGridRow {
  if (!current) {
    return { ...row, receiptState: null };
  }

  const receiptSent = current.receiptStatus === "sent";

  return {
    ...row,
    shared: projectCurrentReceiptFields(
      row.shared,
      current.receiptStatus,
      current.delivery,
    ),
    receiptStatus: current.receiptStatus,
    receiptSent,
    receiptSentAt: receiptSent
      ? (current.delivery?.attemptedAt ?? row.receiptSentAt)
      : null,
    receiptState: current.delivery,
  };
}

type DonationRow = ContributionGiverColumns & {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number;
  currency: string;
  status: string | null;
  donation_type: string | null;
  payment_method: string | null;
  is_recurring: boolean | null;
  recurring_interval: string | null;
  notes: string | null;
  stripe_payment_intent_id: string | null;
  gift_date: string;
  campaign_id: string | null;
  pledge_id: string | null;
  processed_at: string | null;
  completed_at: string | null;
  failed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  stripe_charge_id: string | null;
  refunded_at: string | null;
  refund_amount: number;
  source: string | null;
  intake_format?: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type DonorRow = {
  id: string;
  party_id: string | null;
  login_id?: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  type: string | null;
  location: string | null;
  organization: string | null;
  notes: string | null;
};

type LoginLabel = {
  display_name: string | null;
  email: string | null;
};

const PENDING_STATUSES = ["pending", "processing"] as const;

/**
 * Expands staff-facing status filters to the raw donation statuses that the
 * grid normalizer maps onto them, so a filtered response never drops rows the
 * unfiltered response labels with the requested status. "pending" covers the
 * in-flight raw states and "completed" covers the legacy settled aliases.
 */
export function expandContributionStatusFilters(
  statuses: readonly string[],
): string[] {
  const expanded = statuses.flatMap((status) => {
    if (status === "pending") {
      return [...PENDING_STATUSES];
    }

    if (status === "completed") {
      return [...SETTLED_DONATION_STATUSES];
    }

    return [status];
  });

  return [...new Set(expanded)];
}

type DonationColumn = SupabaseColumn<Tables<"donations">>;

const SORT_COLUMN_BY_FIELD = {
  giftDate: "gift_date",
  createdAt: "created_at",
  amount: "amount",
  status: "status",
  paymentMethod: "payment_method",
  source: "source",
} satisfies Record<ContributionSortField, DonationColumn>;

const NULLABLE_SORT_FIELDS: ReadonlySet<ContributionSortField> = new Set([
  "createdAt",
  "status",
  "paymentMethod",
  "source",
]);

function searchPattern(search: string) {
  return postgrestQuoted(likeContainsPattern(search));
}

function normalizeSearchIds(ids: Iterable<string>) {
  return [...new Set(ids)].filter(Boolean);
}

const DONOR_MATCH_CAP = 200;

async function resolveMatchingDonorIds(
  sessionClient: SessionReader,
  tenantId: string,
  search: string | null,
): Promise<{ donorIds: string[]; truncated: boolean }> {
  if (!search) {
    return { donorIds: [], truncated: false };
  }

  const pattern = searchPattern(search);

  const [donorsResult, linkedDonorIds] = await Promise.all([
    sessionClient
      .from("donors")
      .select("id")
      .eq("tenant_id", tenantId)
      .or(
        `name.ilike.${pattern},email.ilike.${pattern},organization.ilike.${pattern}`,
      )
      .order("id", { ascending: true })
      .limit(DONOR_MATCH_CAP + 1),
    donorIdsLinkedToMatchingLogins(
      sessionClient,
      tenantId,
      search,
      LINKED_LOGIN_MATCH_CAP + 1,
    ),
  ]);

  if (donorsResult.error) {
    throw new ApiHttpError(500, donorsResult.error.message);
  }

  const directDonors = donorsResult.data ?? [];

  const donorIds = new Set<string>(
    directDonors.slice(0, DONOR_MATCH_CAP).map((row) => row.id),
  );

  for (const id of linkedDonorIds.slice(0, LINKED_LOGIN_MATCH_CAP)) {
    donorIds.add(id);
  }

  return {
    donorIds: [...donorIds],
    truncated:
      directDonors.length > DONOR_MATCH_CAP ||
      linkedDonorIds.length > LINKED_LOGIN_MATCH_CAP,
  };
}

const CONTRIBUTION_SELECT_COLUMNS = `id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, donation_type, payment_method, is_recurring, recurring_interval, notes, stripe_payment_intent_id, gift_date, campaign_id, pledge_id, processed_at, completed_at, failed_at, error_code, error_message, stripe_charge_id, refunded_at, refund_amount, source, intake_format, created_at, updated_at, ${CONTRIBUTION_GIVER_COLUMNS}`;

const UUID_FILTER_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export type StaffFilteredContributionsArgs = Pick<
  Database["public"]["Functions"]["staff_contribution_list"]["Args"],
  "p_fund_ids" | "p_missionary_ids" | "p_receipt_statuses"
>;

export function buildStaffFilteredContributionsArgs(
  filters: Pick<
    AdminContributionsParams["filters"],
    "fundIds" | "missionaryIds" | "receiptStatuses"
  >,
): StaffFilteredContributionsArgs | "empty" | null {
  const hasFund = filters.fundIds.length > 0;
  const hasMissionary = filters.missionaryIds.length > 0;
  const hasReceipt = filters.receiptStatuses.length > 0;

  if (!hasFund && !hasMissionary && !hasReceipt) {
    return null;
  }

  const validFundIds = filters.fundIds.filter((id) =>
    UUID_FILTER_PATTERN.test(id),
  );

  if (hasFund && validFundIds.length === 0) {
    return "empty";
  }

  const validMissionaryIds = filters.missionaryIds.filter((id) =>
    UUID_FILTER_PATTERN.test(id),
  );

  if (hasMissionary && validMissionaryIds.length === 0) {
    return "empty";
  }

  const args: StaffFilteredContributionsArgs = {};

  if (hasFund) {
    args.p_fund_ids = validFundIds;
  }

  if (hasMissionary) {
    args.p_missionary_ids = validMissionaryIds;
  }

  if (hasReceipt) {
    args.p_receipt_statuses = [...filters.receiptStatuses];
  }

  return args;
}

interface ContributionQueryBuilder<TSelf> {
  in: (
    column: "status" | "donation_type" | "payment_method" | "source",
    values: readonly string[],
  ) => TSelf;
  gte: (column: "gift_date" | "amount", value: string | number) => TSelf;
  lte: (column: "gift_date" | "amount", value: string | number) => TSelf;
  is: (column: "is_anonymous", value: boolean) => TSelf;
  or: (filters: string) => TSelf;
  order: (
    column: DonationColumn | "id",
    options?: { ascending?: boolean; nullsFirst?: boolean },
  ) => TSelf;
  limit: (count: number) => PromiseLike<{
    data: DonationRow[] | null;
    error: { message: string } | null;
  }>;
}

function createBaseContributionQuery(
  sessionClient: SessionReader,
  tenantId: string,
  filteredArgs: StaffFilteredContributionsArgs | null,
) {
  return sessionClient
    .rpc("staff_contribution_list", filteredArgs ?? {})
    .select(CONTRIBUTION_SELECT_COLUMNS)
    .eq("tenant_id", tenantId)
    .or(COUNTED_INTAKE_FILTER);
}

function applyBaseFilters<TQuery extends ContributionQueryBuilder<TQuery>>(
  query: TQuery,
  params: AdminContributionsParams,
  directSearchableDonorIds: string[],
): TQuery {
  const { filters, search } = params;
  let filteredQuery = query;

  if (filters.statuses.length > 0) {
    filteredQuery = filteredQuery.in(
      "status",
      expandContributionStatusFilters(filters.statuses),
    );
  }

  if (filters.contributionTypes.length > 0) {
    filteredQuery = filteredQuery.in(
      "donation_type",
      filters.contributionTypes,
    );
  }

  if (filters.paymentMethods.length > 0) {
    filteredQuery = filteredQuery.in("payment_method", filters.paymentMethods);
  }

  if (filters.sources.length > 0) {
    filteredQuery = filteredQuery.in("source", filters.sources);
  }

  if (filters.dateFrom) {
    filteredQuery = filteredQuery.gte("gift_date", filters.dateFrom);
  }

  if (filters.dateTo) {
    filteredQuery = filteredQuery.lte("gift_date", filters.dateTo);
  }

  if (filters.amountMin !== null) {
    filteredQuery = filteredQuery.gte("amount", filters.amountMin);
  }

  if (filters.amountMax !== null) {
    filteredQuery = filteredQuery.lte("amount", filters.amountMax);
  }

  if (filters.anonymousOnly) {
    filteredQuery = filteredQuery.is("is_anonymous", true);
  }

  if (search) {
    const pattern = searchPattern(search);

    const searchConditions = [
      `stripe_payment_intent_id.ilike.${pattern}`,
      `stripe_charge_id.ilike.${pattern}`,
    ];

    const searchClause =
      directSearchableDonorIds.length > 0
        ? `donor_id.in.(${directSearchableDonorIds.join(",")}),${searchConditions.join(",")}`
        : searchConditions.join(",");

    filteredQuery = filteredQuery.or(searchClause);
  }

  return filteredQuery;
}

function applyCursor<TQuery extends ContributionQueryBuilder<TQuery>>(
  query: TQuery,
  params: AdminContributionsParams,
): TQuery {
  const { cursor, sort } = params;

  if (!cursor) {
    return query;
  }

  const column = SORT_COLUMN_BY_FIELD[sort.field];
  const comparator = sort.direction === "desc" ? "lt" : "gt";
  const afterId = `id.${comparator}.${cursor.id}`;

  if (cursor.value === null) {
    return query.or(`and(${column}.is.null,${afterId})`);
  }

  const parsedString = z.string().safeParse(cursor.value);

  const literal = parsedString.success
    ? postgrestQuoted(parsedString.data)
    : String(cursor.value);

  const laterNulls = NULLABLE_SORT_FIELDS.has(sort.field)
    ? `,${column}.is.null`
    : "";

  return query.or(
    `${column}.${comparator}.${literal},and(${column}.eq.${literal},${afterId})${laterNulls}`,
  );
}

function getCursorValue(row: DonationRow, field: ContributionSortField) {
  switch (field) {
    case "amount": {
      return row.amount;
    }

    case "createdAt": {
      return row.created_at;
    }

    case "status": {
      return row.status;
    }

    case "paymentMethod": {
      return row.payment_method;
    }

    case "source": {
      return row.source;
    }

    case "giftDate": {
      return row.gift_date;
    }

    default: {
      return row.gift_date;
    }
  }
}

async function fetchContributionRelations(
  sessionClient: SessionReader,
  tenantId: string,
  rows: DonationRow[],
) {
  const donorIds = normalizeSearchIds(rows.map((row) => row.donor_id || ""));
  const donationIds = normalizeSearchIds(rows.map((row) => row.id));

  const [donorsResult, stagedGiftsResult] = await Promise.all([
    donorIds.length > 0
      ? sessionClient
          .from("donors")
          .select(
            "id, party_id, name, email, phone, type, location, organization, notes",
          )
          .eq("tenant_id", tenantId)
          .in("id", donorIds)
      : Promise.resolve({ data: [], error: null }),
    donationIds.length > 0
      ? sessionClient
          .from("staged_gifts")
          .select(
            "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status",
          )
          .eq("tenant_id", tenantId)
          .in("donation_id", donationIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (donorsResult.error) {
    throw new ApiHttpError(500, donorsResult.error.message);
  }

  if (stagedGiftsResult.error) {
    throw new ApiHttpError(500, stagedGiftsResult.error.message);
  }

  const donorRows: DonorRow[] = donorsResult.data ?? [];

  const loginByParty = await linkedLoginsByParty(
    sessionClient,
    tenantId,
    donorRows.map((donor) => donor.party_id ?? ""),
  );

  for (const donor of donorRows) {
    donor.login_id = donor.party_id
      ? (loginByParty.get(donor.party_id) ?? null)
      : null;
  }

  const profileIds = normalizeSearchIds(
    donorRows.map((donor) => donor.login_id || ""),
  );

  const directory = await loadCrmMemberDirectory(
    sessionClient,
    tenantId,
    profileIds,
  );

  const stagedGiftRows = stagedGiftsResult.data ?? [];

  return {
    donorsById: new Map(donorRows.map((donor) => [donor.id, donor])),
    profilesById: new Map<string, LoginLabel>(
      [...directory].map(([id, entry]) => [
        id,
        { display_name: entry.name, email: entry.email },
      ]),
    ),
    stagedGiftRows,
    stagedGiftsByDonationId: new Map(
      stagedGiftRows.map((gift) => [gift.donation_id, gift]),
    ),
  };
}

async function fetchFilteredDonationRows(
  sessionClient: SessionReader,
  tenantId: string,
  params: AdminContributionsParams,
  limit: number,
): Promise<{ rows: DonationRow[]; searchTruncated: boolean }> {
  const filteredArgs = buildStaffFilteredContributionsArgs(params.filters);

  if (filteredArgs === "empty") {
    return { rows: [], searchTruncated: false };
  }

  const { donorIds: matchingDonorIds, truncated: searchTruncated } =
    await resolveMatchingDonorIds(sessionClient, tenantId, params.search);

  if (params.search && matchingDonorIds.length === 0) {
    const transactionSearchOnly =
      params.search.startsWith("pi_") || params.search.startsWith("ch_");

    if (!transactionSearchOnly) {
      return { rows: [], searchTruncated };
    }
  }

  const baseQuery = createBaseContributionQuery(
    sessionClient,
    tenantId,
    filteredArgs,
  );

  const sortColumn = SORT_COLUMN_BY_FIELD[params.sort.field];

  const orderedQuery = applyCursor(
    applyBaseFilters(baseQuery, params, matchingDonorIds)
      .order(sortColumn, {
        ascending: params.sort.direction === "asc",
        nullsFirst: false,
      })
      .order("id", {
        ascending: params.sort.direction === "asc",
      }),
    params,
  );

  const { data, error } = await orderedQuery.limit(limit);

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  return { rows: data ?? [], searchTruncated };
}

export async function listAdminContributions(
  sessionClient: SessionReader,
  tenantId: string,
  params: AdminContributionsParams,
): Promise<AdminContributionsListResponse> {
  const { rows, searchTruncated } = await fetchFilteredDonationRows(
    sessionClient,
    tenantId,
    params,
    params.limit + 1,
  );

  const pageRows = rows.slice(0, params.limit);
  const hasMore = rows.length > params.limit;

  const relationData = await fetchContributionRelations(
    sessionClient,
    tenantId,
    pageRows,
  );

  const sharedInputs = await loadSharedContributionRowInputs(sessionClient, {
    readMissionaryLabels: (ids) =>
      loadCrmMissionaryLabels(sessionClient, tenantId, ids),
    tenantId,
    donations: pageRows,
    stagedGifts: relationData.stagedGiftRows,
  });

  const receiptStates = await loadStaffReceiptDeliveryStates(
    sessionClient,
    pageRows.map((row) => row.id),
  );

  const gridRows = pageRows.map((donationRow) => {
    const donation = applyEffectiveContributionToDonation(
      donationRow,
      sharedInputs.effectiveByDonationId,
    );

    const isPosted = sharedInputs.postedDonationIds.has(donationRow.id);

    const donor = donation.donor_id
      ? (relationData.donorsById.get(donation.donor_id) ?? null)
      : null;

    const donorProfile =
      donor?.login_id === null || donor?.login_id === undefined
        ? null
        : (relationData.profilesById.get(donor.login_id) ?? null);

    const fund =
      donation.fund_id === null
        ? null
        : {
            id: donation.fund_id,
            name: sharedInputs.fundNamesById.get(donation.fund_id) ?? null,
          };

    const missionary =
      donation.missionary_id === null
        ? null
        : {
            id: donation.missionary_id,
            display_name:
              sharedInputs.missionaryLabelsById.get(donation.missionary_id) ??
              null,
          };

    const stagedGift = relationData.stagedGiftsByDonationId.get(donation.id);

    return withCurrentReceipt(
      buildContributionGridRow({
        donation,
        // Effective amounts drive display; refund truth uses the provider charge.
        refundBasis: { originalAmountCents: donationRow.amount },
        amountNetOfRefunds: isPosted,
        donor,
        profile: donorProfile,
        giver: contributionGiverFromColumns(donationRow),
        fund,
        missionary,
        stagedGift: stagedGift ?? null,
        corrections: sharedInputs.correctionsByDonationId.get(donation.id),
        designationSet: sharedInputs.designationSetByDonationId.get(
          donation.id,
        ),
      }),
      receiptStates.get(donationRow.id),
    );
  });

  const lastRow = pageRows.at(-1);

  const nextCursor =
    hasMore && lastRow !== undefined
      ? encodeContributionCursor({
          id: lastRow.id,
          field: params.sort.field,
          direction: params.sort.direction,
          value: getCursorValue(lastRow, params.sort.field),
        })
      : null;

  return {
    rows: gridRows,
    nextCursor,
    hasMore,
    searchTruncated,
    limit: params.limit,
    sort: params.sort,
    filters: params.filters,
  };
}

const summaryFigureSchema = z.union([
  z.number(),
  z
    .string()
    .trim()
    .regex(/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/)
    .transform(Number.parseFloat)
    .pipe(z.number()),
]);

const summaryRowSchema = z.object({
  total_received: summaryFigureSchema,
  successful_count: summaryFigureSchema,
  pending_amount: summaryFigureSchema,
  pending_count: summaryFigureSchema,
  average_gift: summaryFigureSchema,
  recurring_count: summaryFigureSchema,
});

export async function summarizeAdminContributions(
  sessionClient: Pick<SessionReader, "rpc">,
): Promise<AdminContributionsSummary> {
  const { data, error } = await sessionClient.rpc(
    "staff_contributions_summary",
  );

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  if (data === null || (Array.isArray(data) && data.length === 0)) {
    return {
      totalReceived: 0,
      successfulCount: 0,
      pendingAmount: 0,
      pendingCount: 0,
      averageGift: 0,
      recurringCount: 0,
    };
  }

  const summary = summaryRowSchema.safeParse(
    Array.isArray(data) ? data[0] : data,
  );

  if (!summary.success) {
    throw new ApiHttpError(500, "Invalid contribution summary.");
  }

  return {
    totalReceived: summary.data.total_received,
    successfulCount: summary.data.successful_count,
    pendingAmount: summary.data.pending_amount,
    pendingCount: summary.data.pending_count,
    averageGift: summary.data.average_gift,
    recurringCount: summary.data.recurring_count,
  };
}
