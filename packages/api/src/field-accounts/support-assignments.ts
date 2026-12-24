import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";
import { createFieldAccountOperationsService } from "./service";

import type {
  SupportAssignmentBlock,
  SupportAssignmentConflict,
  SupportAssignmentsAnswer,
} from "./answer";

const BLOCKED: Record<SupportAssignmentBlock, string> = {
  currency_not_confirmed:
    "No currency is confirmed for this legal entity’s Field Accounts. Confirm it to create a support assignment.",
  currency_not_supported:
    "Field Accounts can only use the currency this legal entity records its gifts in. Asym has to add support for another one first.",
};

const CONFLICTS: Record<SupportAssignmentConflict, string> = {
  label_taken:
    "This legal entity already has a support assignment with this name. Choose another name.",
  command_reused:
    "This request was already used for something else. Reload the page and try again.",
};

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listSupportAssignments(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.support_assignments.read",
        result.cause,
        "Support assignments couldn’t be read. Try again.",
      );
    }

    const answer: SupportAssignmentsAnswer = result.page;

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

    const result = await service.createSupportAssignment(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(
        400,
        "invalid",
        "Check the name and the currency, then try again.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "The confirmed currency changed since you opened this form. Check it, then create the support assignment again.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(409, result.reason, CONFLICTS[result.reason]);
    }

    if (result.outcome === "blocked") {
      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.support_assignments.create",
        result.cause,
        "We couldn’t confirm that the support assignment was created. Try again: it won’t be created twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.manage_assignments", roleClasses: ["staff"] },
);
