import { NextResponse } from "next/server";

import { ACCOUNTING_MONTH_CHANGE } from "../../command-registry/accounting";
import { accessOf } from "../../command-registry/entry";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import { PERIODS_CHANGED, PERIOD_REFUSED } from "./periods-answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { AnswerOf } from "../../command-registry/entry";
import type { AccountingPeriodsAnswer, PeriodRefusal } from "./periods-answer";
import type { ChangeResult } from "./service-answers";

const WORDS = {
  refused: PERIOD_REFUSED,
  stale: PERIODS_CHANGED,
  blocked: {
    ...BLOCKED,
    setup_not_started: "Start accounting setup before you close any months.",
  },
};

const answer = (body: AccountingPeriodsAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getPeriods(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_periods",
          result.cause,
          "Your months couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", periods: result.periods });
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
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result: ChangeResult<
      AnswerOf<typeof ACCOUNTING_MONTH_CHANGE>,
      PeriodRefusal
    > = await service.changePeriod(await ensureJsonBody(request));

    return answerChange("admin.accounting.change_period", result, WORDS);
  },
  accessOf(ACCOUNTING_MONTH_CHANGE),
);
