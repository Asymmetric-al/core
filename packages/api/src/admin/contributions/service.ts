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
import { ApiHttpError, toApiHttpError } from "../../shared/http-errors";
import { COUNTED_INTAKE_FILTER } from "../../shared/line-based-gifts";
import { linkedLoginsByParty } from "../../shared/queries";
import {
  likeContainsPattern,
  postgrestQuoted,
} from "../shared/postgrest-filter-values";
import { loadSharedGiftDisputes } from "../contribution-shared/gift-disputes";
import {
  CONTRIBUTION_GIVER_COLUMNS,
  contributionGiverFromColumns,
} from "../contribution-shared/giver-visibility";
import type { ContributionGiverColumns } from "../contribution-shared/giver-visibility";
import {
  isGiftListMissing,
  POSTED_ONLY_GIFT_COLUMNS,
} from "../contribution-shared/posted-only-gifts";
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
  posted_only?: boolean;
  recorded_outside_asym?: boolean;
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

function searchPattern(search: string) {
  return postgrestQuoted(likeContainsPattern(search));
}

function normalizeSearchIds(ids: Iterable<string>) {
  return [...new Set(ids)].filter(Boolean);
}

const DONOR_MATCH_CAP = 200;

async function readMatchingDonors(
  sessionClient: SessionReader,
  tenantId: string,
  search: string,
) {
  const matching = await sessionClient
    .rpc("search_donor_ids", {
      p_tenant_id: tenantId,
      p_term: search,
      p_limit: DONOR_MATCH_CAP + 1,
    })
    .order("id", { ascending: true });

  if (matching.error?.code !== "PGRST202") {
    return matching;
  }

  const pattern = searchPattern(search);

  return await sessionClient
    .from("donors")
    .select("id")
    .eq("tenant_id", tenantId)
    .or(
      `name.ilike.${pattern},email.ilike.${pattern},organization.ilike.${pattern}`,
    )
    .order("id", { ascending: true })
    .limit(DONOR_MATCH_CAP + 1);
}

async function resolveMatchingDonorIds(
  sessionClient: SessionReader,
  tenantId: string,
  search: string | null,
): Promise<{ donorIds: string[]; truncated: boolean }> {
  if (!search) {
    return { donorIds: [], truncated: false };
  }

  const [donorsResult, linkedDonorIds] = await Promise.all([
    readMatchingDonors(sessionClient, tenantId, search),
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

type StaffContributionListArgs =
  Database["public"]["Functions"]["staff_contribution_list"]["Args"];

function nonEmpty(values: readonly string[]) {
  return values.length > 0 ? [...values] : undefined;
}

function buildStaffContributionListArgs(
  params: AdminContributionsParams,
  filteredArgs: StaffFilteredContributionsArgs | null,
  searchDonorIds: readonly string[],
  limit: number,
): StaffContributionListArgs {
  const { cursor, filters, search, sort } = params;

  return {
    ...filteredArgs,
    p_statuses: nonEmpty(expandContributionStatusFilters(filters.statuses)),
    p_donation_types: nonEmpty(filters.contributionTypes),
    p_payment_methods: nonEmpty(filters.paymentMethods),
    p_sources: nonEmpty(filters.sources),
    p_gift_date_from: filters.dateFrom ?? undefined,
    p_gift_date_to: filters.dateTo ?? undefined,
    p_amount_min: filters.amountMin ?? undefined,
    p_amount_max: filters.amountMax ?? undefined,
    p_anonymous_only: filters.anonymousOnly,
    p_search_pattern: search ? likeContainsPattern(search) : undefined,
    p_search_donor_ids: search ? nonEmpty(searchDonorIds) : undefined,
    p_sort: SORT_COLUMN_BY_FIELD[sort.field],
    p_descending: sort.direction === "desc",
    p_after_id: cursor?.id,
    p_after_value:
      cursor === null || cursor.value === null
        ? undefined
        : String(cursor.value),
    p_limit: limit,
  };
}

async function readContributionPage(
  sessionClient: SessionReader,
  tenantId: string,
  sort: AdminContributionsParams["sort"],
  args: StaffContributionListArgs,
  limit: number,
) {
  const ascending = sort.direction === "asc";
  const column = SORT_COLUMN_BY_FIELD[sort.field];

  const gifts = await sessionClient
    .rpc("staff_gift_list", args)
    .select(`${CONTRIBUTION_SELECT_COLUMNS}, ${POSTED_ONLY_GIFT_COLUMNS}`)
    .eq("tenant_id", tenantId)
    .or(COUNTED_INTAKE_FILTER)
    .order(column, { ascending, nullsFirst: false })
    .order("id", { ascending })
    .limit(limit);

  if (!isGiftListMissing(gifts.error)) {
    return gifts;
  }

  return await sessionClient
    .rpc("staff_contribution_list", args)
    .select(CONTRIBUTION_SELECT_COLUMNS)
    .eq("tenant_id", tenantId)
    .or(COUNTED_INTAKE_FILTER)
    .order(column, { ascending, nullsFirst: false })
    .order("id", { ascending })
    .limit(limit);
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
            "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status, gift_date",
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

  const { data, error } = await readContributionPage(
    sessionClient,
    tenantId,
    params.sort,
    buildStaffContributionListArgs(
      params,
      filteredArgs,
      matchingDonorIds,
      limit,
    ),
    limit,
  );

  if (error) {
    throw toApiHttpError(error, "Failed to load contributions.");
  }

  const rows: DonationRow[] = data ?? [];

  return { rows, searchTruncated };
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

  const [receiptStates, disputes] = await Promise.all([
    loadStaffReceiptDeliveryStates(
      sessionClient,
      pageRows.map((row) => row.id),
    ),
    loadSharedGiftDisputes(
      sessionClient,
      tenantId,
      pageRows.flatMap((row) =>
        row.intake_format === "line_based" ? [row.id] : [],
      ),
    ),
  ]);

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
        refundBasis: {
          originalAmountCents: donationRow.amount,
          correctionCents: sharedInputs.correctionCentsByDonationId.get(
            donationRow.id,
          ),
        },
        amountNetOfRefunds: isPosted,
        isPosted,
        dispute: disputes.get(donationRow.id),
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
