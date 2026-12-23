import { z } from "zod";

import { expandStoredValueSpellings } from "./filter-variants";
import { loadCrmMissionaryLabels } from "./member-labels";
import { buildCrmGridRow } from "./model";
import { encodeCrmCursor } from "./query";
import type { AdminCrmParams, CrmSortField } from "./query";
import { ApiHttpError } from "../../shared/http-errors";
import { linkedLoginsByParty } from "../../shared/queries";

import type { AdminCrmListResponse } from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { SupabaseColumn } from "../shared/supabase-filter-builder";
import type { Donor } from "@asym/database/types";

type DonorRow = Parameters<typeof buildCrmGridRow>[0];

type DonorColumn = SupabaseColumn<Donor>;

const SORT_COLUMN_BY_FIELD = {
  updatedAt: "updated_at",
  createdAt: "created_at",
  name: "name",
  recordType: "type",
  lifecycleStatus: "status",
  lifetimeGiving: "total_given",
  lastGiftAt: "last_gift_date",
} satisfies Record<CrmSortField, DonorColumn>;

function normalizeIds(ids: Iterable<string>) {
  return [...new Set(ids)].filter(Boolean);
}

interface DonorQueryBuilder<TSelf> {
  in: (column: "type" | "status", values: readonly string[]) => TSelf;
  overlaps: (column: "tags", value: readonly string[]) => TSelf;
  not: (column: "profile_id", operator: "is", value: null) => TSelf;
  is: (column: DonorColumn | "profile_id", value: null) => TSelf;
  order: (
    column: DonorColumn,
    options?: { ascending?: boolean; nullsFirst?: boolean },
  ) => TSelf;
  or: (filters: string) => TSelf;
  gt: (column: "id", value: string) => TSelf;
  lt: (column: "id", value: string) => TSelf;
  limit: (count: number) => TSelf;
}

function applyBaseFilters<TQuery extends DonorQueryBuilder<TQuery>>(
  query: TQuery,
  params: AdminCrmParams,
): TQuery {
  const { filters } = params;
  let nextQuery = query;

  // Writers stored these columns in several spellings (`at_risk`, `At Risk`),
  // so each filter value matches all of them.
  if (filters.recordTypes.length > 0) {
    nextQuery = nextQuery.in(
      "type",
      expandStoredValueSpellings(filters.recordTypes),
    );
  }

  if (filters.lifecycleStatuses.length > 0) {
    nextQuery = nextQuery.in(
      "status",
      expandStoredValueSpellings(filters.lifecycleStatuses),
    );
  }

  if (filters.tags.length > 0) {
    nextQuery = nextQuery.overlaps("tags", filters.tags);
  }

  if (filters.hasPortal === true) {
    nextQuery = nextQuery.not("profile_id", "is", null);
  } else if (filters.hasPortal === false) {
    nextQuery = nextQuery.is("profile_id", null);
  }

  return nextQuery;
}

function isNumber(value: string | number): value is number {
  return typeof value === "number";
}

function cursorLiteral(value: string | number) {
  if (isNumber(value)) {
    return String(value);
  }

  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function rowOrder({ sort }: AdminCrmParams) {
  const column = SORT_COLUMN_BY_FIELD[sort.field];
  const ascending = sort.direction === "asc";

  return {
    column,
    ascending,
    nullsFirst: column === "last_gift_date" && ascending,
  };
}

function applyOrderAndCursor<TQuery extends DonorQueryBuilder<TQuery>>(
  query: TQuery,
  params: AdminCrmParams,
): TQuery {
  const { cursor } = params;
  const { column, ascending, nullsFirst } = rowOrder(params);

  const orderedQuery = query
    .order(column, { ascending, nullsFirst })
    .order("id", { ascending });

  if (!cursor) {
    return orderedQuery;
  }

  const after = ascending ? "gt" : "lt";
  const afterId = `id.${after}.${cursorLiteral(cursor.id)}`;

  if (cursor.value === null) {
    return nullsFirst
      ? orderedQuery.or(
          `${column}.not.is.null,and(${column}.is.null,${afterId})`,
        )
      : orderedQuery.is(column, null)[after]("id", cursor.id);
  }

  const value = cursorLiteral(cursor.value);
  const later = `${column}.${after}.${value},and(${column}.eq.${value},${afterId})`;

  return orderedQuery.or(nullsFirst ? later : `${later},${column}.is.null`);
}

function getCursorValue(donor: DonorRow, field: CrmSortField) {
  if (field === "lifetimeGiving") {
    const value = donor.total_given;

    if (value === null) {
      return null;
    }

    return Number(value) || 0;
  }

  return donor[SORT_COLUMN_BY_FIELD[field]];
}

function toWholeCents(value: number | string | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : 0;
}

function newerIsoTimestamp(
  first: string | null | undefined,
  second: string | null | undefined,
): string | null {
  if (!first) {
    return second ?? null;
  }

  if (!second) {
    return first;
  }

  const firstMs = Date.parse(first);
  const secondMs = Date.parse(second);

  if (!Number.isFinite(firstMs)) {
    return second;
  }

  if (!Number.isFinite(secondMs)) {
    return first;
  }

  return secondMs > firstMs ? second : first;
}

const nullableString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const nullableAmount = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const donorPostedSummaryRowSchema = z.object({
  donor_id: z.string().min(1),
  posted_cents: nullableAmount,
  last_posted_at: nullableString,
});

const donorPostedSummaryRowsSchema = z.array(donorPostedSummaryRowSchema);

const donorRowSchema = z.object({
  id: z.string().min(1),
  party_id: nullableString,
  profile_id: nullableString,
  ministry_assignment_id: nullableString,
  name: nullableString,
  email: nullableString,
  phone: nullableString,
  avatar_url: nullableString,
  location: nullableString,
  type: nullableString,
  status: nullableString,
  total_given: nullableAmount,
  last_gift_date: nullableString,
  tags: z
    .array(z.string())
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  organization: nullableString,
  title: nullableString,
  notes: nullableString,
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});

const donorRowsSchema = z.array(donorRowSchema);

const DONOR_LIST_COLUMNS =
  "ministry_assignment_id, name, email, phone, avatar_url, location, type, status, total_given, last_gift_date, tags, organization, title, notes, created_at, updated_at";

const keptGivingPageSchema = z.union([
  z.tuple([z.object({ ready: z.literal(false) })]).transform(() => null),
  donorRowsSchema,
]);

async function loadDonorPostedSummaries(
  sessionClient: RequestSessionClient,
  tenantId: string,
  donorIds: string[],
): Promise<Map<string, { postedCents: number; lastPostedAt: string | null }>> {
  const summaries = new Map<
    string,
    { postedCents: number; lastPostedAt: string | null }
  >();

  if (donorIds.length === 0) {
    return summaries;
  }

  const { data, error } = await sessionClient.rpc(
    "crm_donor_posted_summaries",
    {
      p_tenant_id: tenantId,
      p_donor_ids: donorIds,
    },
  );

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  const parsed = donorPostedSummaryRowsSchema.safeParse(data ?? []);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid donor posted summary row.");
  }

  for (const row of parsed.data) {
    summaries.set(row.donor_id, {
      postedCents: toWholeCents(row.posted_cents),
      lastPostedAt: row.last_posted_at ?? null,
    });
  }

  return summaries;
}

const orNull = <T>(values: T[]) => (values.length > 0 ? values : null);

async function fetchDonorsByKeptGiving(
  sessionClient: RequestSessionClient,
  tenantId: string,
  params: AdminCrmParams,
  limit: number,
): Promise<DonorRow[] | null> {
  const { cursor, filters } = params;
  const { column, ascending, nullsFirst } = rowOrder(params);

  const { data, error } = await sessionClient
    .rpc("crm_donors_by_giving", {
      p_tenant_id: tenantId,
      p_sort: column,
      p_descending: !ascending,
      p_limit: limit,
      p_after_value: cursor?.value?.toString() ?? null,
      p_after_id: cursor?.id ?? null,
      p_term: params.search,
      p_types: orNull(expandStoredValueSpellings(filters.recordTypes)),
      p_statuses: orNull(expandStoredValueSpellings(filters.lifecycleStatuses)),
      p_tags: orNull(filters.tags),
      p_has_portal: filters.hasPortal,
    })
    .select(`ready, id, profile_id, ${DONOR_LIST_COLUMNS}`)
    .order(column, { ascending, nullsFirst })
    .order("id", { ascending });

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  const parsed = keptGivingPageSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid CRM donor row.");
  }

  return parsed.data;
}

async function fetchFilteredDonorRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
  params: AdminCrmParams,
  limit: number,
): Promise<{ rows: DonorRow[]; needsPostedEnrichment: boolean }> {
  const sortColumn = SORT_COLUMN_BY_FIELD[params.sort.field];
  const { filters } = params;

  const firstUnfilteredTextPage =
    ["name", "type", "status"].includes(sortColumn) &&
    !params.search &&
    !params.cursor &&
    !filters.recordTypes.length &&
    !filters.lifecycleStatuses.length &&
    !filters.tags.length &&
    filters.hasPortal === null;

  let donors;
  let needsPostedEnrichment = false;
  let donorsFromTable = false;

  if (
    params.sort.field === "lifetimeGiving" ||
    params.sort.field === "lastGiftAt"
  ) {
    const rows = await fetchDonorsByKeptGiving(
      sessionClient,
      tenantId,
      params,
      limit,
    );

    if (rows) {
      return { rows, needsPostedEnrichment };
    }

    donors = params.search
      ? sessionClient.rpc("search_crm_donors", {
          p_tenant_id: tenantId,
          p_term: params.search,
        })
      : sessionClient.rpc("crm_donors_list", { p_tenant_id: tenantId });
  } else if (firstUnfilteredTextPage) {
    donorsFromTable = true;
    donors = sessionClient.rpc("crm_donor_text_page", {
      p_column: sortColumn,
      p_descending: params.sort.direction === "desc",
      p_limit: limit,
      p_tenant_id: tenantId,
    });
  } else if (params.search || filters.hasPortal !== null) {
    needsPostedEnrichment = true;
    donors = sessionClient.rpc("crm_donor_rows", {
      p_tenant_id: tenantId,
      p_term: params.search,
    });
  } else {
    needsPostedEnrichment = true;
    donorsFromTable = true;
    donors = sessionClient.from("donors");
  }

  let query = donors
    .select(
      `id, ${donorsFromTable ? "party_id" : "profile_id"}, ${DONOR_LIST_COLUMNS}`,
    )
    .eq("tenant_id", tenantId);

  query = applyBaseFilters(query, params);
  query = applyOrderAndCursor(query, params);

  const { data, error } = await query.limit(limit);

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  const parsed = donorRowsSchema.safeParse(data ?? []);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid CRM donor row.");
  }

  if (donorsFromTable) {
    const logins = await linkedLoginsByParty(
      sessionClient,
      tenantId,
      parsed.data.map((row) => row.party_id ?? ""),
    );

    for (const row of parsed.data) {
      row.profile_id = row.party_id ? (logins.get(row.party_id) ?? null) : null;
    }
  }

  return {
    rows: parsed.data,
    needsPostedEnrichment,
  };
}

export async function listAdminCrmRecords(
  sessionClient: RequestSessionClient,
  tenantId: string,
  params: AdminCrmParams,
): Promise<AdminCrmListResponse> {
  const { rows, needsPostedEnrichment } = await fetchFilteredDonorRows(
    sessionClient,
    tenantId,
    params,
    params.limit + 1,
  );

  const pageRows = rows.slice(0, params.limit);
  const hasMore = rows.length > params.limit;

  const assignmentIds = normalizeIds(
    pageRows.map((d) => d.ministry_assignment_id || ""),
  );

  const [missionaryNames, postedSummaries] = await Promise.all([
    loadCrmMissionaryLabels(sessionClient, tenantId, assignmentIds),
    needsPostedEnrichment
      ? loadDonorPostedSummaries(
          sessionClient,
          tenantId,
          pageRows.map((d) => d.id),
        )
      : Promise.resolve(
          new Map<
            string,
            { postedCents: number; lastPostedAt: string | null }
          >(),
        ),
  ]);

  const enrichedPageRows = needsPostedEnrichment
    ? pageRows.map((donor) => {
        const posted = postedSummaries.get(donor.id);

        if (!posted) {
          return donor;
        }

        return {
          ...donor,
          total_given: toWholeCents(donor.total_given) + posted.postedCents,
          last_gift_date: newerIsoTimestamp(
            donor.last_gift_date,
            posted.lastPostedAt,
          ),
        };
      })
    : pageRows;

  const gridRows = enrichedPageRows.map((donor) => {
    const key = donor.ministry_assignment_id;
    const owner = key && missionaryNames.has(key) ? key : null;

    return buildCrmGridRow(
      donor,
      owner ? (missionaryNames.get(owner) ?? null) : null,
      owner,
    );
  });

  let nextCursor: string | null = null;
  const last = enrichedPageRows.at(-1);

  if (hasMore && last) {
    nextCursor = encodeCrmCursor({
      id: last.id,
      field: params.sort.field,
      direction: params.sort.direction,
      value: getCursorValue(last, params.sort.field),
    });
  }

  return {
    rows: gridRows,
    nextCursor,
    hasMore,
    limit: params.limit,
    sort: params.sort,
    filters: params.filters,
  };
}
