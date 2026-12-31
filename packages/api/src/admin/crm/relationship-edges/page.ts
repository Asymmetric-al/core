import {
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "@asym/database/types";
import type { RelationshipPage } from "@asym/database/types";
import { z } from "zod";
import { listPartyRoles } from "../../../crm/party-roles";
import { ApiHttpError } from "../../../shared/api-http-error";
import { listPartyEdges } from "./service";

type Options = Parameters<typeof listPartyEdges>[0];

const projection = z.strictObject({
  tenant_id: z.guid(),
  party_id: z.guid(),
  display_name: z.string(),
  party_kind: partyKindSchema,
  org_type: partyOrgTypeSchema.nullable(),
  lifecycle_status: partyLifecycleSchema,
  donor_id: z.guid().nullable(),
  worker_id: z.guid().nullable(),
  tags: z.array(z.string()).nullable(),
});

async function records({ tenantId, sessionClient }: Options, ids: string[]) {
  const { data, error } = await sessionClient
    .rpc("crm_party_rows", {
      p_tenant_id: tenantId,
      p_term: null,
    })
    .select(
      "tenant_id,party_id,display_name,party_kind,org_type,lifecycle_status,donor_id,worker_id,tags",
    )
    .in("party_id", ids);

  if (error) {
    throw new ApiHttpError(500, "Failed to load relationship records.");
  }

  const parsed = z.array(projection).safeParse(data);

  if (
    !parsed.success ||
    parsed.data.some(
      (row) => row.tenant_id !== tenantId || !ids.includes(row.party_id),
    )
  ) {
    throw new ApiHttpError(500, "Invalid relationship records.");
  }

  return parsed.data;
}

export async function relationshipPage(
  options: Options,
): Promise<RelationshipPage> {
  const { partyId, canReadGiving } = options;
  const page = await listPartyEdges(options);

  const ids = new Set(
    page.rows.flatMap((row) => [row.from_party_id, row.to_party_id]),
  );

  if (partyId) {
    ids.add(partyId);
  }

  const keys = [...ids];
  const projections = [];

  for (let i = 0; i < keys.length; i += 100) {
    projections.push(records(options, keys.slice(i, i + 100)));
  }

  const rows = (await Promise.all(projections)).flat();
  const donorLinks: Record<string, string> = {};
  const workerLinks: Record<string, string> = {};

  for (const row of rows) {
    if (row.donor_id && row.tags !== null) {
      donorLinks[row.party_id] = row.donor_id;
    }

    if (row.worker_id) {
      workerLinks[row.party_id] = row.worker_id;
    }
  }

  if (!partyId) {
    return { ...page, donorLinks, workerLinks, party: null };
  }

  const record = rows.find((row) => row.party_id === partyId);

  if (!record) {
    throw new ApiHttpError(404, "Record not found.");
  }

  const roles = await listPartyRoles({ ...options, partyId });

  return {
    ...page,
    donorLinks,
    workerLinks,
    party: {
      id: partyId,
      displayName: record.display_name,
      kind: record.party_kind,
      orgType: record.org_type,
      lifecycleStatus: record.lifecycle_status,
      donorId: donorLinks[partyId] ?? null,
      workerId: record.worker_id,
      roles: roles.filter((role) => role.role_key !== "donor" || canReadGiving),
    },
  };
}
