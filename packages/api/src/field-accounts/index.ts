import { NextResponse } from "next/server";

import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, notFound, scopeOf } from "./responses";
import { createFieldAccountOperationsService } from "./service";

import type { FieldAccountsDoorwayAnswer } from "./answer";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getDoorway(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.read",
        result.cause,
        "Field Accounts couldn’t be read. Try again.",
      );
    }

    const answer: FieldAccountsDoorwayAnswer =
      result.outcome === "found"
        ? { state: "found", doorway: result.doorway }
        : { state: "blocked", reason: result.reason };

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.view", roleClasses: ["staff"] },
);
