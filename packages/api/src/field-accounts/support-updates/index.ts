import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type { SupportUpdatesAnswer } from "./answer";

const NOT_FOUND =
  "This support assignment or sign-in wasn’t found. Use Refresh, then try again.";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readSupportUpdates(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.support_updates.read",
        result.cause,
        "The updates people get couldn’t be read. Try again.",
      );
    }

    const answer: SupportUpdatesAnswer = result.answer;

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.view_assignments", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size > 0) {
      return notFound(NOT_FOUND);
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.saveSupportUpdates(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", "Check your choices, then try again.");
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Somebody changed these updates in the meantime. Nothing was saved. Look at what is chosen now, then try again.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.support_updates.save",
        result.cause,
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.manage_people", roleClasses: ["staff"] },
);
