import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type { IntegrityBlock } from "./answer";

const OPERATION = "admin.field_accounts.checks.repair";

const BUSY =
  "Asym is working on this gift right now. Nothing was added. Try again in a minute.";

const BLOCKED: Record<IntegrityBlock, string> = {
  other_cause:
    "Only Asym support can repair this problem. Nothing was changed.",
  repaired:
    "What was missing has been added already. Nothing changed now. The next check confirms it.",
  cleared: "This problem is solved already. Nothing changed now.",
  gift_counted:
    "Everything about this gift is in the accounts already. Nothing was added. The next check closes this problem.",
  opening_differs:
    "The starting position has a problem, so this gift could be in it already. Nothing was added. Contact support: the starting position has to be right first.",
  gift_busy: BUSY,
  link_busy: BUSY,
  start_busy: BUSY,
  no_link:
    "This gift is for a fund or missionary that counts for no support assignment. Nothing was added. Once it counts for one, Asym adds the gift by itself.",
  no_account_in_currency:
    "The support assignment of this gift has no field account in the gift’s currency. Nothing was added. Contact support if this gift should count.",
  needs_opening:
    "This gift is from before Field Accounts started, so it belongs to the starting position. Nothing was added. Contact support.",
  error:
    "Asym tried to add what’s missing, and that failed. Nothing was added. Contact support.",
  unknown:
    "What’s missing couldn’t be added. Nothing was changed. Contact support.",
};

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.repairIntegrityCase(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(
        "This problem wasn’t found. Reload the page and try again.",
      );
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "This request isn’t complete. Nothing was added. Reload the page and try again.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "This problem changed after you opened it. Nothing was added. Look at it again before you try once more.",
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
      if (result.code) {
        console.error(`[${OPERATION}] field_account_gift_failed`, {
          requestId,
          code: result.code,
        });
      }

      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        OPERATION,
        result.cause,
        "We couldn’t confirm that this was added. Try again: it won’t be added twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.repair_integrity", roleClasses: ["staff"] },
);
