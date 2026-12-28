import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { createPayoutsService } from "./payouts-service";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";

import type { OperationContext } from "../../shared/with-operation";
import type { PayoutAnswer, PayoutsAnswer } from "./payouts-answer";

const VIEW = {
  capability: "accounting.view",
  roleClasses: ["staff"],
} as const;

const answer = (body: PayoutAnswer | PayoutsAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createPayoutsService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(async (context) => {
  const result = await serviceOf(context).getPayouts(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_payout_list",
        result.cause,
        "Your payouts couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", payouts: result.payouts });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);

export const PAYOUT = withOperation<{
  params: Promise<{ payoutId: string }>;
}>(async (context, routeContext) => {
  const params = await routeContext?.params;
  const scope = scopeOf(context.request.nextUrl.searchParams);

  const result = await serviceOf(context).getPayout(
    scope && { ...scope, payoutId: params?.payoutId ?? null },
  );

  switch (result.outcome) {
    case "payout_not_found": {
      return refuse(404, "payout_not_found", "This payout wasn’t found.");
    }

    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_payout_parts",
        result.cause,
        "This payout couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", detail: result.detail });
    }

    case "list_changed": {
      return answer({ state: "changed" });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);
