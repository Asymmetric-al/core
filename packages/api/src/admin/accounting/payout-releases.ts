import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  PAYOUT_RELEASE_BLOCKED,
  PAYOUTS_CHANGED,
} from "./payout-releases-answer";
import { createPayoutReleasesService } from "./payout-releases-service";
import { RELEASE_REFUSED } from "./releases-answer";
import { NO_STORE, answerChange, failed, notFound, refuse } from "./responses";

import type { OperationContext } from "../../shared/with-operation";
import type { PayoutReviewAnswer } from "./payout-releases-answer";

const WORDS = {
  refused: RELEASE_REFUSED,
  stale: PAYOUTS_CHANGED,
  blocked: PAYOUT_RELEASE_BLOCKED,
};

const answer = (body: PayoutReviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createPayoutReleasesService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const REVIEW = withOperation(
  async (context) => {
    const result = await serviceOf(context).getReview(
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
          "admin.accounting.read_payout_review",
          result.cause,
          "The payouts to release couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", review: result.review });
      }

      case "books_not_started": {
        return answer({ state: "books_not_started" });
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

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.create_payout_release",
      await serviceOf(context).createRelease(
        await ensureJsonBody(context.request),
      ),
      WORDS,
    ),
  { capability: "accounting.release", roleClasses: ["staff"] },
);
