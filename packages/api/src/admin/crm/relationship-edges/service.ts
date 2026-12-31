import { rpcArgs, relationshipEdgeSchema } from "@asym/database/types";
import { z } from "zod";
import { edgeCursor } from "./query";
import type { EdgeQuery } from "./query";
import { ApiHttpError } from "../../../shared/api-http-error";
import type { RequestSessionClient } from "../../../shared/request-session-client";

export {
  DERIVED_RELATIONSHIP_KINDS,
  RELATIONSHIP_PROVENANCE,
} from "@asym/database/types";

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
    .array(relationshipEdgeSchema)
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
