import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { answerSave } from "./responses";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listReimbursementPackages(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound("Payment packages weren’t found.");
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "An expense in this package was handed over in another package. Refresh the page and try again.",
      );
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.reimbursement_packages.read",
        result.cause,
        "The payment packages couldn’t be read. Try again.",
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
      "admin.field_accounts.reimbursement_packages.prepare",
      await service.prepareReimbursementPackage(await ensureJsonBody(request)),
      {
        missing:
          "One of these expenses wasn’t found. Reload the page and try again.",
        stale:
          "One of these expenses was handed over meanwhile. Nothing was saved. Choose again from what is still ready.",
      },
    );
  },
  { capability: "expenses.reimburse", roleClasses: ["staff"] },
);
