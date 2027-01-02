import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { notFound } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { NOT_FOUND, answerSave } from "./responses";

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
      "admin.field_accounts.opening.withdraw",
      await service.withdrawOpening(await ensureJsonBody(request)),
      {
        invalid: "Nothing was discarded. Reload the page and try again.",
        stale:
          "Somebody changed this opening meanwhile. Nothing was discarded. Look at what it says now.",
        blocked:
          "These Field Accounts have started, so their opening can’t be discarded any more.",
        unconfirmed:
          "We couldn’t confirm that the opening was discarded. Try again: it won’t happen twice.",
      },
    );
  },
  { capability: "field_accounts.prepare_opening", roleClasses: ["staff"] },
);
