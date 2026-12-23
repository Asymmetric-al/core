import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { ensureJsonBody, logApiError } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { createAccountingOperationsService } from "./service";

import type { AccountingBlock, AccountingDoorwayAnswer } from "./answer";

const NO_STORE = { "Cache-Control": "private, no-store" };

const databaseError = z.object({
  code: z.string().optional(),
  hint: z.string().nullish(),
});

const BLOCKED: Record<AccountingBlock, string> = {
  legal_entity_missing:
    "Your organization has no legal entity yet, so accounting can’t start.",
  multi_entity_not_ready:
    "Accounting works with one legal entity for now. Setup for more than one isn’t available yet.",
};

const refuse = (
  status: number,
  code: string,
  error: string,
  extra: { currentRevision?: number } = {},
) =>
  NextResponse.json({ code, error, ...extra }, { status, headers: NO_STORE });

const notFound = () =>
  refuse(404, "not_permitted_or_not_found", "Accounting wasn’t found.");

function failed(operation: string, cause: unknown, message: string) {
  const error = databaseError.safeParse(cause);
  const refusal = error.success ? databaseStaffRefusal(error.data) : null;

  if (refusal) {
    return refusal;
  }

  logApiError(operation, cause);

  return refuse(503, "unavailable", message);
}

function scopeOf(search: URLSearchParams) {
  const names = [...search.keys()];

  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : null;
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getReadyForAccounting(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.accounting.read",
        result.cause,
        "Accounting couldn’t be read. Try again.",
      );
    }

    const answer: AccountingDoorwayAnswer =
      result.outcome === "found"
        ? { state: "found", doorway: result.doorway }
        : { state: "blocked", reason: result.reason };

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.startSetup(await ensureJsonBody(request));

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", "Check the request and try again.");
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Accounting setup changed since you opened this page. The page now shows the latest.",
        { currentRevision: result.currentRevision },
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
      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.accounting.start_setup",
        result.cause,
        "Accounting setup couldn’t be confirmed. Check the page before you try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
