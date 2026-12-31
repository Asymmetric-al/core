import { rpcArgs, partyRoleSchema } from "@asym/database/types";
import { z } from "zod";
import { ApiHttpError } from "../shared/api-http-error";
import type { RequestSessionClient } from "../shared/request-session-client";

export async function listPartyRoles({
  tenantId,
  partyId,
  sessionClient,
}: {
  tenantId: string;
  partyId: string;
  sessionClient: Pick<RequestSessionClient, "rpc">;
}) {
  const { data, error } = await sessionClient.rpc(
    "crm_derived_roles",
    rpcArgs("crm_derived_roles", {
      p_tenant_id: tenantId,
      p_party_id: partyId,
    }),
  );

  if (error) {
    if (error.code === "42501") {
      throw new ApiHttpError(403, "CRM staff access required.");
    }

    throw new ApiHttpError(500, "Failed to load party roles.");
  }

  const parsed = z.array(partyRoleSchema).safeParse(data);

  if (
    !parsed.success ||
    parsed.data.some(
      (row) => row.tenant_id !== tenantId || row.party_id !== partyId,
    )
  ) {
    throw new ApiHttpError(500, "Invalid party roles response.");
  }

  return parsed.data;
}
