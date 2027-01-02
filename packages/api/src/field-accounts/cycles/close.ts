import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type { SupportCycleBlock } from "./answer";

const OPERATION = "admin.field_accounts.cycles.close";

const BLOCKED: Record<SupportCycleBlock, string> = {
  not_started:
    "Field Accounts haven’t started for this legal entity, so there is no cycle to close.",
  collecting:
    "This cycle hasn’t ended yet. Nothing was closed. You can close it after its last day.",
  waiting_for_evidence:
    "Asym is still adding gifts of this cycle to the accounts. Nothing was closed. Check again in a few minutes.",
  needs_finance_review:
    "Gifts of this cycle need a decision first. Nothing was closed. The cycle says which.",
  blocked_by_integrity:
    "The figures of this cycle don’t pass every check. Nothing was closed, and no gift or balance changed. Contact support.",
};

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.closeSupportCycle(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(
        "This support cycle wasn’t found. Reload the page and try again.",
      );
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "This request isn’t complete. Nothing was closed. Reload the page and review the cycle again.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "This cycle changed after you opened it. Nothing was closed. Review it again, then close it.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    if (result.outcome === "blocked") {
      if (result.unproved) {
        console.error(`[${OPERATION}] support_cycle_unproved`, {
          requestId,
          unproved: result.unproved,
        });
      }

      return refuse(409, result.state, BLOCKED[result.state]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        OPERATION,
        result.cause,
        "We couldn’t confirm that this cycle was closed. Try again: it won’t be closed twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.close_cycles", roleClasses: ["staff"] },
);
