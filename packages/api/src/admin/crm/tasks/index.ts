import { NextResponse } from "next/server";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";
import { parseCrmTaskQuery } from "./query";
import { listCrmTasks } from "./service";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const params = parseCrmTaskQuery(new URL(request.url).searchParams);

      return NextResponse.json(
        await listCrmTasks(sessionClient, auth.tenantId, params),
      );
    } catch (error) {
      return toErrorResponse(error, "Failed to load CRM tasks.", requestId);
    }
  },
  { capability: "admin.crm.manage" },
);
