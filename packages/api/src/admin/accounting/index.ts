import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import {
  NO_STORE,
  failed,
  notSaved,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import { createAccountingOperationsService } from "./service";

import type { AccountingDoorwayAnswer } from "./answer";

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

    if (result.outcome === "unavailable") {
      return notSaved("admin.accounting.start_setup", result.cause);
    }

    if (result.outcome === "unconfirmed") {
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
