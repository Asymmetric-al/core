import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.chooseSupportCadence(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound("This choice wasn’t found. Reload the page.");
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "Choose how often cycles close. Nothing was changed.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Somebody else chose how often cycles close. Nothing was changed. Look at the choice they made first.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for another choice. Reload the page and try again.",
      );
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.cycles.cadence",
        result.cause,
        "We couldn’t confirm that your choice was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.close_cycles", roleClasses: ["staff"] },
);
