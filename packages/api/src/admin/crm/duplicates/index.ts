import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";
import { parseDuplicatePairsQuery } from "./query";
import { listDuplicatePairs } from "./service";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const params = parseDuplicatePairsQuery(
        new URL(request.url).searchParams,
      );

      return NextResponse.json(
        await listDuplicatePairs(sessionClient, auth.tenantId, params),
        { headers: SESSION_CACHE_HEADERS },
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load possible duplicates.",
        requestId,
      );
    }
  },
  { capability: "admin.crm.manage", roleClasses: ["staff"] },
);
