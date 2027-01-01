import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { NOT_FOUND } from "./responses";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.reviewOpening(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "Choose the first day of these Field Accounts, then review again.",
      );
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.opening.review",
        result.cause,
        "The review couldn’t be finished. Try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);
