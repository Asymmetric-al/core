import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import {
  answerRead,
  libraryService,
  notPermitted,
  resourceIdOf,
} from "../resource-library/route-parts";
import { NO_STORE, failed, refuse } from "../starting-guide/refusals";

import type { ResourceChangeResult } from "../resource-library/service";

const ACCESS = {
  capability: "workspace_resources.manage",
  roleClasses: ["staff"],
} as const;

const INVALID = {
  invalid:
    "Some of this can’t be saved. Check how long each field is, remove any unusual characters and try again.",
  link_not_allowed:
    "This web address can’t be used. Enter a full address of a public website, starting with https://, without a user name or password.",
} as const;

const REFUSALS = {
  stale: "The resource changed since you opened this page.",
  semantic_conflict:
    "This request was already used for something else. Reload the page and try again.",
  draft_not_ready:
    "The resource needs a title, a description, a web address and somebody to offer it to before you can publish it.",
  not_published: "The resource isn’t published.",
} as const;

function answerChange(result: ResourceChangeResult, operation: string) {
  if (result.outcome === "applied" || result.outcome === "exact_replay") {
    return NextResponse.json(result, { headers: NO_STORE });
  }

  if (result.outcome === "not_permitted") {
    return notPermitted();
  }

  if (result.outcome === "unavailable") {
    return failed(
      operation,
      result.cause,
      "The change wasn’t made. Try again.",
    );
  }

  if (result.outcome === "unconfirmed") {
    return failed(
      operation,
      result.cause,
      "The change couldn’t be confirmed. Check the page before you try again.",
    );
  }

  if (result.outcome === "invalid" || result.outcome === "link_not_allowed") {
    return refuse(400, result.outcome, INVALID[result.outcome]);
  }

  return NextResponse.json(
    {
      code: result.outcome,
      error: REFUSALS[result.outcome],
      standing: result.standing,
    },
    { status: 409, headers: NO_STORE },
  );
}

export const GET_LIST = withOperation(async (operation) => {
  const { searchParams } = operation.request.nextUrl;

  return answerRead(
    await libraryService(operation).listForStaff({
      search: searchParams.get("q"),
      after: searchParams.get("after"),
    }),
    "admin.resource_library.list",
  );
}, ACCESS);

export const GET = withOperation(async (operation) => {
  const resourceId = await resourceIdOf(operation.routeContext);

  return resourceId
    ? answerRead(
        await libraryService(operation).readForStaff(resourceId),
        "admin.resource_library.read",
      )
    : notPermitted();
}, ACCESS);

export const PUT = withOperation(async (operation) => {
  const resourceId = await resourceIdOf(operation.routeContext);

  return resourceId
    ? answerChange(
        await libraryService(operation).saveDraft(
          resourceId,
          await ensureJsonBody(operation.request),
        ),
        "admin.resource_library.save_draft",
      )
    : notPermitted();
}, ACCESS);

export const POST = withOperation(async (operation) => {
  const resourceId = await resourceIdOf(operation.routeContext);

  return resourceId
    ? answerChange(
        await libraryService(operation).changeOffer(
          resourceId,
          await ensureJsonBody(operation.request),
        ),
        "admin.resource_library.change_offer",
      )
    : notPermitted();
}, ACCESS);
