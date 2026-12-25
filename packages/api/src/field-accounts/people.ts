import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";
import { createFieldAccountOperationsService } from "./service";

import type {
  SupportAccessBlock,
  SupportPeopleAnswer,
  SupportPersonConflict,
} from "./answer";

const BLOCKED: Record<SupportAccessBlock, string> = {
  no_login:
    "This person has no sign-in yet, so they can’t be given access. Nothing changed.",
  several_logins:
    "This person has more than one sign-in here, so access can’t be given. Nothing changed.",
  own_access: "You can’t give yourself access. Ask another finance user.",
};

const CONFLICTS: Record<SupportPersonConflict, string> = {
  command_reused:
    "This request was already used for something else. Reload the page and try again.",
  already_associated:
    "This person is already associated with this support balance. Nothing changed.",
  already_ended: "This association already has an end. Nothing changed.",
};

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listSupportPeople(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.people.read",
        result.cause,
        "The people on this support assignment couldn’t be read. Try again.",
      );
    }

    const answer: SupportPeopleAnswer = result.page;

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

    const result = await service.saveSupportPerson(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound();
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", "Check your answers, then try again.");
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(409, result.reason, CONFLICTS[result.reason]);
    }

    if (result.outcome === "blocked") {
      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.people.save",
        result.cause,
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.manage_people", roleClasses: ["staff"] },
);
