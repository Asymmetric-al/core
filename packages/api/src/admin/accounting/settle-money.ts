import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  NO_STORE,
  answerChange,
  answerFound,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import {
  MONEY_BLOCKED,
  MONEY_CHANGED,
  MONEY_NOT_POSTED,
} from "./settle-money-answer";
import { createSettleMoneyService } from "./settle-money-service";

import type { OperationContext } from "../../shared/with-operation";
import type { MoneyPreviewAnswer } from "./settle-money-answer";

const answer = (body: MoneyPreviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createSettleMoneyService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(
  async (context) =>
    answerFound(
      "admin.accounting.read_unexplained_money",
      await serviceOf(context).read(
        scopeOf(context.request.nextUrl.searchParams),
      ),
      "The money that waits for your decision couldn’t be read. Try again.",
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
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
        return refuse(409, "stale", MONEY_CHANGED);
      }

      case "unavailable": {
        return failed(
          "admin.accounting.check_unexplained_money",
          result.cause,
          "This couldn’t be checked. Try again.",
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
      "admin.accounting.settle_unexplained_money",
      await serviceOf(context).post(await ensureJsonBody(context.request)),
      {
        refused: MONEY_NOT_POSTED,
        stale: MONEY_CHANGED,
        blocked: MONEY_BLOCKED,
      },
    ),
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
