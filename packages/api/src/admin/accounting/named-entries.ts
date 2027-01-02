import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { ENTRY_CHANGED, ENTRY_REFUSED } from "./entries-answer";
import { NAMED_BLOCKED } from "./named-entries-answer";
import { createNamedEntriesService } from "./named-entries-service";
import {
  NO_STORE,
  answerChange,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";

import type { OperationContext } from "../../shared/with-operation";
import type {
  NamedChoicesAnswer,
  NamedPreviewAnswer,
} from "./named-entries-answer";

const MANAGE = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const answer = (body: NamedChoicesAnswer | NamedPreviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createNamedEntriesService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(async (context) => {
  const result = await serviceOf(context).getChoices(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_named_choices",
        result.cause,
        "What is waiting for these gifts couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", choices: result.found });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, MANAGE);

export const PREVIEW = withOperation(async (context) => {
  const result = await serviceOf(context).previewNamedEntry(
    await ensureJsonBody(context.request),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "invalid": {
      return refuse(400, "invalid", "Check the request and try again.");
    }

    case "unavailable": {
      return failed(
        "admin.accounting.preview_named",
        result.cause,
        "This entry couldn’t be checked. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", preview: result.found });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, MANAGE);

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.post_named",
      await serviceOf(context).postNamedEntry(
        await ensureJsonBody(context.request),
      ),
      {
        refused: ENTRY_REFUSED,
        stale: ENTRY_CHANGED,
        blocked: NAMED_BLOCKED,
      },
    ),
  MANAGE,
);
