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

    const result = await service.readOpeningCorrections(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.opening_corrections.read",
        result.cause,
        "We couldn’t check earlier gifts. Try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.correct_opening", roleClasses: ["staff"] },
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

    const result = await service.correctOpening(await ensureJsonBody(request));

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "This request wasn’t complete. Reload the page, then review the gift again.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "The gift or the opening changed. Check the latest figures, then review the gift again.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for another correction. Check what is shown now, then review the gift again.",
      );
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.opening_corrections.record",
        result.cause,
        "We couldn’t confirm the correction. You can retry it safely.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.correct_opening", roleClasses: ["staff"] },
);
