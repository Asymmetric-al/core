import { NextResponse } from "next/server";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";
import { parsePartyQuery, parsePartyScope } from "./query";
import { listParties, partyFacets } from "./service";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const params = parsePartyQuery(new URL(request.url).searchParams);

      return NextResponse.json(
        await listParties(sessionClient, auth.tenantId, params),
      );
    } catch (error) {
      return toErrorResponse(error, "Failed to load CRM parties.", requestId);
    }
  },
  { capability: "admin.crm.manage" },
);

export const GET_FACETS = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const scope = parsePartyScope(new URL(request.url).searchParams);

      return NextResponse.json(
        await partyFacets(sessionClient, auth.tenantId, scope),
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load CRM filter options.",
        requestId,
      );
    }
  },
  { capability: "admin.crm.manage" },
);

export { POST_KIND } from "./kind";
