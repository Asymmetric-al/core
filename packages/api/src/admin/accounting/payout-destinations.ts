import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  DESTINATION_BLOCKED,
  DESTINATION_CHANGED,
  DESTINATION_REFUSED,
} from "./payout-destinations-answer";
import { createPayoutDestinationsService } from "./payout-destinations-service";
import { answerChange, answerFound, scopeOf } from "./responses";

import type { OperationContext } from "../../shared/with-operation";

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createPayoutDestinationsService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(
  async (context) =>
    answerFound(
      "admin.accounting.read_destinations",
      await serviceOf(context).getDestinations(
        scopeOf(context.request.nextUrl.searchParams),
      ),
      "The bank accounts of your payouts couldn’t be read. Try again.",
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.link_destination",
      await serviceOf(context).link(await ensureJsonBody(context.request)),
      {
        refused: DESTINATION_REFUSED,
        stale: DESTINATION_CHANGED,
        blocked: DESTINATION_BLOCKED,
      },
    ),
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
