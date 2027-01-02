import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { answerRecordsChange } from "./responses";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.releaseFieldRecordsHold(
      await ensureJsonBody(request),
    );

    if (result.outcome === "already_released") {
      return refuse(
        409,
        "already_released",
        "This hold was already released. Look at what it says now.",
      );
    }

    return answerRecordsChange("admin.field_accounts.records.release", result, {
      invalid: "Choose why this hold ends, then try again.",
      missing: "This hold wasn’t found. Reload the page and try again.",
    });
  },
  { capability: "field_accounts.manage_records", roleClasses: ["staff"] },
);
