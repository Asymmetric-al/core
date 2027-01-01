import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound();
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.continueOpeningShadow(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "This request wasn’t complete. Reload the page, then continue the comparison.",
      );
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.opening_shadow.continue",
        result.cause,
        "We couldn’t confirm the last step. Continue the comparison: no gift is counted twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);
