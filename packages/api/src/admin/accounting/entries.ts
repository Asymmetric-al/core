import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { ENTRY_BLOCKED, ENTRY_CHANGED, ENTRY_REFUSED } from "./entries-answer";
import {
  NO_STORE,
  answerChange,
  answerFailure,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import { createAccountingOperationsService } from "./service";

import type { OperationContext } from "../../shared/with-operation";
import type {
  AccountingEntriesAnswer,
  EntryDetailAnswer,
  EntryPreviewAnswer,
} from "./entries-answer";

const WORDS = {
  refused: ENTRY_REFUSED,
  stale: ENTRY_CHANGED,
  blocked: ENTRY_BLOCKED,
};

const VIEW = {
  capability: "accounting.view",
  roleClasses: ["staff"],
} as const;

const MANAGE = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const answer = (
  body: AccountingEntriesAnswer | EntryDetailAnswer | EntryPreviewAnswer,
) => NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createAccountingOperationsService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(async (context) => {
  const result = await serviceOf(context).getEntries(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_entries",
        result.cause,
        "Your entries couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", entries: result.entries });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);

export const ENTRY = withOperation<{
  params: Promise<{ entryId: string }>;
}>(async (context, routeContext) => {
  const params = await routeContext?.params;

  const scope = scopeOf(context.request.nextUrl.searchParams);

  const result = await serviceOf(context).getEntry(
    scope && { ...scope, entryId: params?.entryId ?? null },
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "entry_unknown": {
      return refuse(404, "entry_unknown", ENTRY_REFUSED.entry_unknown);
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_entry",
        result.cause,
        "This entry couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ entry: result.entry });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);

export const PREVIEW = withOperation(async (context) => {
  const result = await serviceOf(context).previewEntry(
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
        "admin.accounting.preview_entry",
        result.cause,
        "This entry couldn’t be checked. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", preview: result.preview });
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
      "admin.accounting.post_entry",
      await serviceOf(context).postEntry(await ensureJsonBody(context.request)),
      WORDS,
    ),
  MANAGE,
);

export const IMPORT = withOperation(async (context) => {
  const result = await serviceOf(context).importJournals(
    await ensureJsonBody(context.request),
  );

  return result.outcome === "answered"
    ? NextResponse.json(result.answer, { headers: NO_STORE })
    : answerFailure("admin.accounting.import_journals", result, ENTRY_BLOCKED);
}, MANAGE);
