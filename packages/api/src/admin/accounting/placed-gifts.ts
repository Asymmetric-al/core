import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  PLACED_GIFTS_CHANGED,
  PLACED_GIFTS_REFUSED,
} from "./placed-gifts-answer";
import { createPlacedGiftsService } from "./placed-gifts-service";
import { answerChange, answerFound, scopeOf } from "./responses";
import { TERMS_BLOCKED } from "./terms";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerFound(
      "admin.accounting.read_placed_gifts",
      await createPlacedGiftsService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getPlacedGifts(scopeOf(request.nextUrl.searchParams)),
      "The gifts your team placed couldn’t be read. Try again.",
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.decide_placed_gifts",
      await createPlacedGiftsService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).decidePlacedGifts(await ensureJsonBody(request)),
      {
        refused: PLACED_GIFTS_REFUSED,
        stale: PLACED_GIFTS_CHANGED,
        blocked: TERMS_BLOCKED,
      },
    ),
  {
    freshProof: true,
    capability: "accounting.confirm_policy",
    roleClasses: ["staff"],
  },
);
