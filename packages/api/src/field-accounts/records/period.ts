import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { PERIOD_REASON_LIMIT } from "./answer";
import { answerRecordsChange } from "./responses";

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.saveFieldRecordsPeriod(
      await ensureJsonBody(request),
    );

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "The records policy changed meanwhile. Nothing was saved. Look at what it says now.",
      );
    }

    return answerRecordsChange("admin.field_accounts.records.period", result, {
      invalid: `Choose one of the periods in the list and say why, on one line of at most ${PERIOD_REASON_LIMIT} characters.`,
      missing:
        "This records policy wasn’t found. Reload the page and try again.",
    });
  },
  { capability: "field_accounts.manage_records", roleClasses: ["staff"] },
);
