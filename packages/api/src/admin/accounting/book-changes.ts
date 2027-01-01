import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { createBookChangesService } from "./book-changes-service";
import { NO_STORE, failed, notFound, scopeOf } from "./responses";

import type { BookChangesAnswer } from "./book-changes-answer";

const answer = (body: BookChangesAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const result = await createBookChangesService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    ).getBookChanges(scopeOf(request.nextUrl.searchParams));

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_book_changes",
          result.cause,
          "The books of this legal entity couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", changes: result.found });
      }

      case "blocked": {
        return answer({ state: "blocked", reason: result.reason });
      }

      default: {
        return result satisfies never;
      }
    }
  },
  { capability: "accounting.view", roleClasses: ["staff"] },
);
