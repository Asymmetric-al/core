import {
  partyFacetsSchema,
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "@asym/database/types";
import type {
  Database,
  PartyFilter,
  PartyScope,
  PartyListRow,
  PartyListResponse,
} from "@asym/database/types";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import { buildPartyLogic, partyOrder, partyScope } from "./predicates";
import { encodePartyCursor } from "./query";
import type { PartyQuery } from "./query";

type PartyRow =
  Database["public"]["Functions"]["crm_party_rows"]["Returns"][number];

function toListRow(row: PartyRow): PartyListRow {
  return {
    id: row.party_id,
    donorId: row.donor_id,
    displayName: row.display_name,
    kind: partyKindSchema.parse(row.party_kind),
    orgType: partyOrgTypeSchema.nullable().parse(row.org_type),
    lifecycleStatus: partyLifecycleSchema.parse(row.lifecycle_status),
    tags: row.tags,
    email: row.email,
    phone: row.phone,
    location: row.location,
    hasLogin: row.has_login,
    isWorker: row.is_worker,
    workerId: row.worker_id,
    householdPartyId: row.household_party_id,
    householdName: row.household_name,
    memberCount: row.member_count,
    contactCount: row.contact_count,
    lastTouchAt: row.last_touch_at,
    createdAt: row.created_at,
    nextTaskSummary: null,
  };
}

function filtersLastTouch(filter: PartyFilter): boolean {
  if ("field" in filter) {
    return filter.field === "lastTouchAt";
  }

  return ("and" in filter ? filter.and : filter.or).some(filtersLastTouch);
}

export async function listParties(
  client: RequestSessionClient,
  tenantId: string,
  params: PartyQuery,
): Promise<PartyListResponse> {
  const { scope, filters, sort, cursor, limit, search } = params;
  const logic = buildPartyLogic(scope, filters, cursor);
  const ascending = sort.dir === "asc";
  const column = partyOrder[sort.field];

  const args: Database["public"]["Functions"]["crm_party_rows"]["Args"] = {
    p_tenant_id: tenantId,
    p_term: search,
  };

  if (sort.field === "lastTouchAt" || filtersLastTouch(filters)) {
    args.p_join_touch = true;
  }

  const query = client.rpc("crm_party_rows", args);

  if (logic) {
    query.or(logic);
  }

  const { data, error } = await query
    .order(
      column,
      sort.field === "kind" ? { ascending, nullsFirst: false } : { ascending },
    )
    .order("party_id", { ascending })
    .limit(limit + 1);

  if (error) {
    throw error;
  }

  if (data.some((row) => row.tenant_id !== tenantId)) {
    throw new Error("Unexpected CRM party scope.");
  }

  const hasMore = data.length > limit;
  const last = data[limit - 1];

  return {
    rows: data.slice(0, limit).map(toListRow),
    limit,
    hasMore,
    nextCursor:
      hasMore && last
        ? encodePartyCursor(scope, sort, last.party_id, last[column])
        : null,
  };
}

export async function partyFacets(
  client: RequestSessionClient,
  tenantId: string,
  scope: PartyScope,
) {
  const { kind, orgType } = partyScope(scope);

  const { data, error } = await client.rpc("crm_party_facets", {
    p_tenant_id: tenantId,
    p_kind: kind,
    p_org_type: orgType,
  });

  if (error) {
    throw error;
  }

  return partyFacetsSchema.parse(data);
}
