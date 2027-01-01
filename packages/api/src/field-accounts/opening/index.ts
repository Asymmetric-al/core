import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { NOT_FOUND, answerSave } from "./responses";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound(NOT_FOUND);
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readOpenings();

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.opening.list",
        result.cause,
        "The setup couldn’t be read. Try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound(NOT_FOUND);
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerSave(
      "admin.field_accounts.opening.prepare",
      await service.prepareOpening(await ensureJsonBody(request)),
      {
        invalid:
          "Nothing was saved. Review the opening, tick the statement, then try again.",
        stale:
          "Something changed since you reviewed this. Nothing was saved. Review it again.",
        blocked:
          "Something now stands in the way of this opening. Nothing was saved. Review it again to see what.",
        unconfirmed:
          "We couldn’t confirm that the opening was saved. Try again: it won’t be saved twice.",
      },
    );
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);
