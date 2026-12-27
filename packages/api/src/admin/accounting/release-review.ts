import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { ReleaseReviewAnswer } from "./releases-answer";

const answer = (body: ReleaseReviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getReleaseReview(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_release_review",
          result.cause,
          "The gifts to release couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", review: result.review });
      }

      case "books_not_started": {
        return answer({ state: "books_not_started" });
      }

      case "nothing_posted": {
        return answer({
          state: "nothing_posted",
          openingDate: result.openingDate,
        });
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
