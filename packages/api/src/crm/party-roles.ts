import { rpcArgs } from "@asym/database/types";
import { z } from "zod";
import { ApiHttpError } from "../shared/api-http-error";
import type { RequestSessionClient } from "../shared/request-session-client";

const provenance = {
  donor: "ledger",
  missionary: "record",
  board_member: "edge",
  volunteer: "edge",
  reference: "edge",
  staff: "membership",
  partner: "tag",
} as const;

const timestamp = z.iso.datetime({ offset: true }).nullable();

const role = z
  .strictObject({
    tenant_id: z.guid(),
    party_id: z.guid(),
    role_key: z.enum([
      "donor",
      "missionary",
      "board_member",
      "volunteer",
      "reference",
      "staff",
      "partner",
    ]),
    since: timestamp,
    until: timestamp,
    provenance: z.enum(provenance),
  })
  .refine((row) => row.provenance === provenance[row.role_key]);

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

  const parsed = z.array(role).safeParse(data);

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
