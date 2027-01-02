import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { CLOSE_BLOCKED, CLOSE_CHANGED, CLOSE_REFUSED } from "./close-answer";
import { createCloseService } from "./close-service";
import { answerChange, answerFound, scopeOf } from "./responses";

import type { OperationContext } from "../../shared/with-operation";

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createCloseService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(
  async (context) =>
    answerFound(
      "admin.accounting.read_close",
      await serviceOf(context).getClose(
        scopeOf(context.request.nextUrl.searchParams),
      ),
      "What this month still needs couldn’t be read. Try again.",
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.hard_close_month",
      await serviceOf(context).closeMonth(
        await ensureJsonBody(context.request),
      ),
      {
        refused: CLOSE_REFUSED,
        stale: CLOSE_CHANGED,
        blocked: CLOSE_BLOCKED,
      },
    ),
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
