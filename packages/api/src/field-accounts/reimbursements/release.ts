import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { createFieldAccountOperationsService } from "../service";
import { answerSave } from "./responses";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerSave(
      "admin.field_accounts.reimbursement_packages.release",
      await service.releaseReimbursementPackage(await ensureJsonBody(request)),
      {
        missing: "This package wasn’t found. Reload the page and try again.",
        stale:
          "This package, or an expense in it, was already handed over. Nothing was saved. Look at what it says now.",
      },
    );
  },
  { capability: "expenses.reimburse", roleClasses: ["staff"] },
);
