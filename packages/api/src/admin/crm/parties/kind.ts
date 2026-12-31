import {
  partyKindRequestSchema,
  readPartyKindAnswer,
  rpcArgs,
} from "@asym/database/types";
import { NextResponse } from "next/server";
import { staffRefusalError } from "../../../identity/staff-refusal";
import { revalidateAdminCrmCache } from "../../../shared/cache-tags";
import { ensureJsonBody } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";

export const POST_KIND = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { partyIds, kind, orgType } = partyKindRequestSchema.parse(
      await ensureJsonBody(request),
    );

    const { data, error } = await sessionClient.rpc(
      "set_crm_party_kind",
      rpcArgs("set_crm_party_kind", {
        p_tenant_id: auth.tenantId,
        p_party_ids: partyIds,
        p_kind: kind,
        p_org_type: orgType ?? null,
      }),
    );

    if (error) {
      throw staffRefusalError(error) ?? error;
    }

    const answer = readPartyKindAnswer(data, partyIds);

    if (answer.records.some(({ outcome }) => outcome === "changed")) {
      revalidateAdminCrmCache(auth.tenantId);
    }

    return NextResponse.json(answer);
  },
  { capability: "admin.crm.manage" },
);
