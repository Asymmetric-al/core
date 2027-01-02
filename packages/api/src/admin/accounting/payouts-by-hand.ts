import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { PAYOUT_RELEASE_BLOCKED } from "./payout-releases-answer";
import { BY_HAND_CHANGED, BY_HAND_REFUSED } from "./payouts-by-hand-answer";
import { createPayoutsByHandService } from "./payouts-by-hand-service";
import { NO_STORE, answerChange, failed, notFound, refuse } from "./responses";

import type { OperationContext } from "../../shared/with-operation";
import type { PayoutPreviewAnswer } from "./payouts-by-hand-answer";

const answer = (body: PayoutPreviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createPayoutsByHandService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const PREVIEW = withOperation(
  async (context) => {
    const result = await serviceOf(context).preview(
      await ensureJsonBody(context.request),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "invalid": {
        return refuse(400, "invalid", "Check the request and try again.");
      }

      case "stale": {
        return refuse(409, "stale", BY_HAND_CHANGED);
      }

      case "unavailable": {
        return failed(
          "admin.accounting.preview_payout_by_hand",
          result.cause,
          "This payout couldn’t be checked. Try again.",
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
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.post_payout_by_hand",
      await serviceOf(context).post(await ensureJsonBody(context.request)),
      {
        refused: BY_HAND_REFUSED,
        stale: BY_HAND_CHANGED,
        blocked: PAYOUT_RELEASE_BLOCKED,
      },
    ),
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
