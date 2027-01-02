import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { createFieldAccountOperationsService } from "../service";
import { HOLD_REFERENCE_LIMIT } from "./answer";
import { answerRecordsChange } from "./responses";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.placeFieldRecordsHold(
      await ensureJsonBody(request),
    );

    return answerRecordsChange("admin.field_accounts.records.hold", result, {
      invalid: `Check your answers, then try again. The reference has at most ${HOLD_REFERENCE_LIMIT} characters, on one line, and the day to look at this again can’t be in the past.`,
      missing:
        "This legal entity or support assignment wasn’t found. Reload the page and try again.",
    });
  },
  { capability: "field_accounts.manage_records", roleClasses: ["staff"] },
);
