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
    "This person has no active missionary sign-in here, so access wasn’t given.",
  several_logins:
    "This person has more than one missionary sign-in here, so access wasn’t given. Ask an administrator to revoke the one they don’t use in Members, then give access.",
  own_access: "You can’t give yourself access. Ask another finance user.",
};

const CONFLICTS: Record<SupportPersonConflict, string> = {
  command_reused:
    "This request was already used for something else. Reload the page and try again.",
  already_associated:
    "This person already has an association in that time. End it first, or start the new one after it ends.",
  already_ended:
    "This association already ends by then. An end can only be moved to an earlier time. Nothing changed.",
  grant_changed:
    "Access changed. Cancel and review the latest access before trying again.",
};

const NOT_FOUND =
  "This support assignment or person wasn’t found. Use Refresh, then try again.";

const INVALID =
  "Check your answers, then try again. If you chose a time, it may have passed: choose a later one, or leave it empty for now.";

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
      return notFound(NOT_FOUND);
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
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", INVALID);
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
