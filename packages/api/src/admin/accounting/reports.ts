import { NextResponse } from "next/server";

import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../../command-registry/accounting";
import { accessOf } from "../../command-registry/entry";
import { withOperation } from "../../shared/with-operation";
import { REPORT_REFUSED } from "./reports-answer";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { AnswerOf } from "../../command-registry/entry";
import type { OperationContext } from "../../shared/with-operation";
import type { ReportLinesAnswer, ReportRefusal } from "./reports-answer";
import type { ReportPartResult } from "./service";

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

export const GET = withOperation(async (context) => {
  const result = await serviceOf(context).getReport(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "refused": {
      return refused(result.reason);
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_report",
        result.cause,
        "Your report couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", report: result.report });
    }

    case "before_opening": {
      return answer({ state: "before_opening", books: result.books });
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
}, READ_REPORT);

function answerPart<Part>(
  operation: string,
  message: string,
  result: ReportPartResult<Part>,
  found: (part: Part) => NextResponse,
) {
  switch (result.outcome) {
    case "found": {
      return found(result);
    }

    case "refused": {
      return refused(result.reason);
    }

    case "unavailable": {
      return failed(operation, result.cause, message);
    }

    case "not_permitted_or_not_found":
    case "books_not_started":
    case "blocked": {
      return notFound();
    }

    default: {
      return result satisfies never;
    }
  }
}

export const LINES = withOperation(
  async (context) =>
    answerPart(
      "admin.accounting.read_report_lines",
      "The lines behind this figure couldn’t be read. Try again.",
      await serviceOf(context).getReportLines(
        scopeOf(context.request.nextUrl.searchParams),
      ),
      ({ page }) => answer({ page }),
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const GAPS = withOperation(
  async (context) =>
    answerPart(
      "admin.accounting.read_report_gaps",
      "What’s missing from this report couldn’t be read. Try again.",
      await serviceOf(context).getReportGaps(
        scopeOf(context.request.nextUrl.searchParams),
      ),
      ({ gaps }) => answer({ gaps }),
    ),
  accessOf(ACCOUNTING_REPORT_GAPS_READ),
);
