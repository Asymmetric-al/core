import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";
import { createFieldAccountOperationsService } from "./service";

import type {
  SupportSourceConflict,
  SupportSourcesAnswer,
} from "./support-source-answer";

const CONFLICTS: Record<SupportSourceConflict, string> = {
  nothing_changed:
    "At least one of these already counts that way, so nothing was saved. Check the list and choose again.",
  command_reused:
    "This request was already used for something else. Reload the page and try again.",
};

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listSupportSources(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.support_sources.read",
        result.cause,
        "Missionaries and funds couldn’t be read. Try again.",
      );
    }

    const answer: SupportSourcesAnswer = result.page;

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.view_assignments", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.setSupportSources(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "Choose between 1 and 200 missionaries and funds, each one once.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Somebody changed one of these since you opened the list, so nothing was saved. Check the list and choose again.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(409, result.reason, CONFLICTS[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.support_sources.set",
        result.cause,
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.manage_assignments", roleClasses: ["staff"] },
);
