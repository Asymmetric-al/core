import {
  CRM_SEARCH_MAX_LENGTH,
  isCrmSearchTerm,
  crmSearchMatch,
  partyKindSchema,
  partyLifecycleSchema,
} from "@asym/database/types";
import type { CrmSearchGroup } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiHttpError, toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";
import type { RequestSessionClient } from "../../../shared/request-session-client";

const recentIds = z.array(z.guid().toLowerCase()).min(1).max(20);

function parseQuery(params: URLSearchParams) {
  const term = params.get("q")?.trim();
  const recent = params.get("recent");
  const ids = recentIds.safeParse(recent?.split(","));
  const expected = Number(term !== undefined) + Number(recent !== null);

  if (params.size === expected && (recent === null || ids.success)) {
    const ordered = ids.success ? [...new Set(ids.data)] : [];

    if (term && isCrmSearchTerm(term)) {
      return { term, ids: ordered };
    }

    if (term === undefined && ids.success) {
      return { ids: ordered };
    }
  }

  throw new ApiHttpError(
    400,
    `Enter 2 to ${CRM_SEARCH_MAX_LENGTH} characters or choose recent records.`,
  );
}

function groupKind(
  kind: string | null,
  orgType: string | null,
): CrmSearchGroup["kind"] {
  const parsed = partyKindSchema.parse(kind);

  if (parsed === "org") {
    return orgType === "church" ? "churches" : "organizations";
  }

  if (parsed === "household") {
    return "households";
  }

  return parsed === "person" ? "people" : "unknown";
}

async function readRecords(
  client: RequestSessionClient,
  tenantId: string,
  params: ReturnType<typeof parseQuery>,
) {
  if (params.term === undefined) {
    const { data, error } = await client
      .rpc("crm_party_rows", { p_tenant_id: tenantId })
      .select(
        "party_id,display_name,party_kind,org_type,donor_id,worker_id,tags,lifecycle_status",
      )
      .in("party_id", params.ids)
      .neq("lifecycle_status", "merged");

    if (error) {
      throw error;
    }

    const records = new Map(data.map((row) => [row.party_id, row]));

    return params.ids.flatMap((id) => {
      const row = records.get(id);

      if (!row || (row.tags === null && row.display_name === "Name withheld")) {
        return [];
      }

      return [
        {
          ...row,
          can_open_list: row.tags !== null,
          matched_by: "recent",
          is_recent: true,
        },
      ];
    });
  }

  const { data, error } = await client.rpc("search_crm_records", {
    p_tenant_id: tenantId,
    p_term: params.term,
    p_limit: 20,
    p_recent_ids: params.ids,
  });

  if (error) {
    throw error;
  }

  return data;
}

export function createCrmSearchHandler(
  ports?: Parameters<typeof withOperation>[2],
) {
  return withOperation(
    async ({ auth, request, requestId, sessionClient }) => {
      try {
        const params = parseQuery(new URL(request.url).searchParams);
        const rows = await readRecords(sessionClient, auth.tenantId, params);
        const groups = new Map<CrmSearchGroup["kind"], CrmSearchGroup>();

        for (const row of rows) {
          const kind = groupKind(row.party_kind, row.org_type);

          const group: CrmSearchGroup = groups.get(kind) ?? {
            kind,
            records: [],
          };

          group.records.push({
            id: row.party_id,
            donorId: row.donor_id,
            workerId: row.worker_id,
            canOpenList: row.can_open_list,
            displayName: row.display_name,
            matchedBy: crmSearchMatch.parse(row.matched_by),
            lifecycleStatus: partyLifecycleSchema.parse(row.lifecycle_status),
            isRecent: row.is_recent,
          });
          groups.set(kind, group);
        }

        return NextResponse.json({ groups: [...groups.values()] });
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to search CRM records.",
          requestId,
        );
      }
    },
    { capability: "admin.crm.manage", roleClasses: ["staff"] },
    ports,
  );
}

export const GET = createCrmSearchHandler();
