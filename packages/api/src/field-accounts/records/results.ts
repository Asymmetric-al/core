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

    const result = await service.recordFieldRecordResults(
      await ensureJsonBody(request),
    );

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "These records changed since you looked. Nothing was recorded. Look at what it says now.",
      );
    }

    return answerRecordsChange("admin.field_accounts.records.results", result, {
      invalid: "This page is out of date. Reload it, then try again.",
      missing: "These records weren’t found. Reload the page and try again.",
    });
  },
  { capability: "field_accounts.manage_records", roleClasses: ["staff"] },
);
