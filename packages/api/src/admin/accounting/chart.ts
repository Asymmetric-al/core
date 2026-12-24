import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import { CHART_CHANGED, CHART_REFUSED } from "./chart-answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { PolicyBlock } from "./answer";
import type { AccountingChartAnswer } from "./chart-answer";

const CHART_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you change any accounts.",
};

const WORDS = {
  refused: CHART_REFUSED,
  stale: CHART_CHANGED,
  blocked: CHART_BLOCKED,
};

const answer = (body: AccountingChartAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getChart(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_chart",
          result.cause,
          "Your chart of accounts couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", chart: result.chart });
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

export const ACCOUNT = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.change_account",
      await service.changeAccount(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const DESIGNATION = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.record_designation",
      await service.recordDesignation(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
