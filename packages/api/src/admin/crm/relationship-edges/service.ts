import { rpcArgs } from "@asym/database/types";
import { z } from "zod";
import { edgeCursor } from "./query";
import type { EdgeQuery } from "./query";
import { ApiHttpError } from "../../../shared/api-http-error";
import type { RequestSessionClient } from "../../../shared/request-session-client";

export const DERIVED_RELATIONSHIP_KINDS = [
  "supports",
  "household_member",
  "org_contact",
] as const;

export const RELATIONSHIP_PROVENANCE = [
  "stored",
  "derived_supports",
  "derived_household",
  "derived_org_contact",
] as const;

const kind = z.enum(["person", "household", "org"]).nullable();
const timestamp = z.iso.datetime({ offset: true }).nullable();

const edge = z
  .strictObject({
    tenant_id: z.guid(),
    edge_key: z.string().min(1),
    from_party_id: z.guid(),
    to_party_id: z.guid(),
    type_key: z.string(),
    type_label: z.string(),
    relationship_role: z.string().nullable(),
    started_at: timestamp,
    ended_at: timestamp,
    provenance: z.enum(RELATIONSHIP_PROVENANCE),
    policy_id: z.literal("supports_policy_v1").nullable(),
    inverse_label: z.string(),
    is_primary: z.boolean(),
    from_name: z.string(),
    from_kind: kind,
    from_org_type: z.string().nullable(),
    to_name: z.string(),
    to_kind: kind,
    to_org_type: z.string().nullable(),
  })
  .refine((row) => {
    if (row.provenance === "stored") {
      return (
        row.policy_id === null &&
        row.edge_key.startsWith("stored:") &&
        !DERIVED_RELATIONSHIP_KINDS.some((k) => k === row.type_key)
      );
    }

    if (row.provenance === "derived_supports") {
      return (
        row.type_key === "supports" &&
        row.policy_id === "supports_policy_v1" &&
        row.edge_key === `supports:${row.from_party_id}:${row.to_party_id}`
      );
    }

    if (row.policy_id !== null) {
      return false;
    }

    return row.provenance === "derived_household"
      ? row.type_key === "household_member" &&
          row.edge_key.startsWith("household:")
      : row.type_key === "org_contact" &&
          row.edge_key.startsWith("org_contact:");
  });

export async function listPartyEdges({
  tenantId,
  canReadGiving,
  sessionClient,
  ...query
}: EdgeQuery & {
  tenantId: string;
  canReadGiving: boolean;
  sessionClient: Pick<RequestSessionClient, "rpc">;
}) {
  const makeCursor = edgeCursor(tenantId, query);

  const { partyId, term, typeKeys, state, field, direction, cursor, limit } =
    query;

  const supportsIncluded = partyId !== null && canReadGiving;

  const { data, error } = await sessionClient.rpc(
    "crm_relationship_list",
    rpcArgs("crm_relationship_list", {
      p_tenant_id: tenantId,
      p_party_id: partyId,
      p_term: term,
      p_type_keys: typeKeys.length ? typeKeys : null,
      p_state: state,
      p_sort: field,
      p_descending: direction === "desc",
      p_after_value: cursor?.value ?? null,
      p_after_key: cursor?.id ?? null,
      p_limit: limit,
    }),
  );

  if (error) {
    if (error.code === "42501") {
      throw new ApiHttpError(403, "CRM staff access required.");
    }

    if (error.code === "22023") {
      throw new ApiHttpError(400, "Invalid relationship options.");
    }

    throw new ApiHttpError(500, "Failed to load relationships.");
  }

  const parsed = z
    .array(edge)
    .max(limit + 1)
    .safeParse(data);

  if (
    !parsed.success ||
    parsed.data.some(
      (row) =>
        row.tenant_id !== tenantId ||
        (partyId !== null &&
          partyId !== row.from_party_id &&
          partyId !== row.to_party_id) ||
        (!supportsIncluded && row.provenance === "derived_supports"),
    )
  ) {
    throw new ApiHttpError(500, "Invalid relationship response.");
  }

  const rows = parsed.data.slice(0, limit);
  const last = rows.at(-1);

  return {
    rows,
    supportsIncluded,
    nextCursor: last && parsed.data.length > limit ? makeCursor(last) : null,
  };
}
