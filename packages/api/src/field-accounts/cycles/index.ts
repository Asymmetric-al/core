import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readSupportCycles(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound("Support cycles weren’t found.");
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.cycles.read",
        result.cause,
        "The support cycles couldn’t be read. Try again.",
      );
    }

    return NextResponse.json(result.answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.close_cycles", roleClasses: ["staff"] },
);
