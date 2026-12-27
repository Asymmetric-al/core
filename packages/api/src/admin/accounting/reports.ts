import { NextResponse } from "next/server";

import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../../command-registry/accounting";
import { accessOf } from "../../command-registry/entry";
import { withOperation } from "../../shared/with-operation";
import { REPORT_REFUSED } from "./reports-answer";
import { gapsAnswerOf, partAnswerOf, reportAnswerOf } from "./reports-results";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { AnswerOf } from "../../command-registry/entry";
import type { OperationContext } from "../../shared/with-operation";
import type { ReportLinesAnswer, ReportRefusal } from "./reports-answer";
import type { ReadAnswer } from "./reports-results";

const READ_REPORT = accessOf(ACCOUNTING_REPORT_READ);

type Answer =
  | AnswerOf<typeof ACCOUNTING_REPORT_READ>
  | AnswerOf<typeof ACCOUNTING_REPORT_GAPS_READ>
  | ReportLinesAnswer;

const answer = (body: Answer) => NextResponse.json(body, { headers: NO_STORE });

const refused = (reason: ReportRefusal) =>
  refuse(
    reason === "report_changed" ? 409 : 422,
    reason,
    REPORT_REFUSED[reason],
  );

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createAccountingOperationsService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

function answered<Body extends Answer>(
  operation: string,
  message: string,
  result: ReadAnswer<Body>,
) {
  switch (result.outcome) {
    case "answered": {
      return answer(result.answer);
    }

    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "refused": {
      return refused(result.reason);
    }

    case "unavailable": {
      return failed(operation, result.cause, message);
    }

    default: {
      return result satisfies never;
    }
  }
}

export const GET = withOperation(
  async (context) =>
    answered(
      "admin.accounting.read_report",
      "Your report couldn’t be read. Try again.",
      reportAnswerOf(
        await serviceOf(context).getReport(
          scopeOf(context.request.nextUrl.searchParams),
        ),
      ),
    ),
  READ_REPORT,
);

export const LINES = withOperation(
  async (context) =>
    answered(
      "admin.accounting.read_report_lines",
      "The lines behind this figure couldn’t be read. Try again.",
      partAnswerOf(
        await serviceOf(context).getReportLines(
          scopeOf(context.request.nextUrl.searchParams),
        ),
        ({ page }) => ({ page }),
      ),
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const GAPS = withOperation(
  async (context) =>
    answered(
      "admin.accounting.read_report_gaps",
      "What’s missing from this report couldn’t be read. Try again.",
      gapsAnswerOf(
        await serviceOf(context).getReportGaps(
          scopeOf(context.request.nextUrl.searchParams),
        ),
      ),
    ),
  accessOf(ACCOUNTING_REPORT_GAPS_READ),
);
