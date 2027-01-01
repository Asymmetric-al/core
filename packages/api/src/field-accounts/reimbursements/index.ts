import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { answerSave } from "./responses";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listReimbursements(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound("Reimbursements weren’t found.");
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.reimbursements.read",
        result.cause,
        "The reimbursements couldn’t be read. Try again.",
      );
    }

    return NextResponse.json(result.answer, { headers: NO_STORE });
  },
  { capability: "expenses.reimburse", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerSave(
      "admin.field_accounts.reimbursements.record",
      await service.recordReimbursementPayment(await ensureJsonBody(request)),
      {
        missing:
          "This payment or expense wasn’t found. Reload the page and try again.",
        stale:
          "Somebody changed the payments of this expense meanwhile. Nothing was saved. Look at what it says now.",
      },
    );
  },
  { capability: "expenses.reimburse", roleClasses: ["staff"] },
);
