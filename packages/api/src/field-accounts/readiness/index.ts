import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readReadiness(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.readiness.read",
        result.cause,
        "We couldn’t check the opening. Refresh to try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound();
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.prepareReadiness(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "We couldn’t read this request. Refresh the setup.",
      );
    }

    if (
      result.outcome === "blocked" ||
      result.outcome === "stale" ||
      result.outcome === "semantic_conflict"
    ) {
      return refuse(
        409,
        result.outcome,
        "The opening needs another check. Refresh to see what changed.",
      );
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.readiness.prepare",
        result.cause,
        "We couldn’t confirm the review. Refresh to check whether it was saved.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);
