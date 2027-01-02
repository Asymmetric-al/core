import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

function nextStep(cause: string) {
  switch (cause) {
    case "sources_changed": {
      return "Gifts changed after the review. Compare the gifts again and save a new review.";
    }

    case "readers_changed": {
      return "Who can see these accounts changed. Check access and save a new review.";
    }

    case "publication_changed": {
      return "Finance saved a missionary view after this review. Refresh, check what missionaries will see and save a new review, even if the choice is the same.";
    }

    case "generation_changed": {
      return "Asym changed after the review. Reload the page and save a new review.";
    }

    case "rehearsal_unavailable": {
      return "The prepared opening is no longer available. Prepare the opening again, compare gifts and save a new review.";
    }

    case "manifest_not_current":
    case "shadow_not_current": {
      return "The opening or comparison changed. Check the first day and compare the gifts again.";
    }

    case "policy_changed":
    case "records_rules_changed":
    case "no_reviewed_schedule": {
      return "Check the policy and how long records must be kept, then save a new review.";
    }

    case "accounts_in_use": {
      return "Earlier activity needs investigation. Check the opening before trying again.";
    }

    default: {
      return "Check what changed in the review and save a new one before trying again.";
    }
  }
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readFieldAccountStart(
      scopeOf(request.nextUrl.searchParams),
    );

    if (
      result.outcome === "not_permitted_or_not_found" ||
      result.outcome === "invalid"
    ) {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.start.read",
        result.cause,
        "We couldn’t check the start. Check again before you try to start.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.start", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound();
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.startFieldAccounts(
      await ensureJsonBody(request),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found":
      case "invalid": {
        return notFound();
      }

      case "already_started": {
        return refuse(
          409,
          result.outcome,
          "These Field Accounts have already started. Refresh to check the first day.",
        );
      }

      case "semantic_conflict": {
        return refuse(
          409,
          result.outcome,
          "This request was already used with a different review. Refresh to check the start.",
        );
      }

      case "blocked": {
        return refuse(
          409,
          "blocked",
          `Field Accounts didn’t start. ${nextStep(result.cause)}`,
        );
      }

      case "unconfirmed":
      case "unavailable": {
        return failed(
          "admin.field_accounts.start",
          result.cause,
          "We couldn’t confirm the start. Check the receipt before trying again.",
        );
      }

      case "applied":
      case "exact_replay": {
        return NextResponse.json(result, { headers: NO_STORE });
      }

      default: {
        throw new TypeError("Unexpected Field Accounts start outcome");
      }
    }
  },
  { capability: "field_accounts.start", roleClasses: ["staff"] },
);
