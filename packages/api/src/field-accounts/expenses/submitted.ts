import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type {
  ExpenseDecisionBlock,
  SubmittedExpensesAnswer,
} from "./claim-answer";

const BLOCKED: Record<ExpenseDecisionBlock, string> = {
  own_expense: "This is your own expense. Another person must decide about it.",
  sent_to_another:
    "This expense was sent to another person, so only they can decide about it.",
  cannot_review:
    "You can’t review expenses for this legal entity any more. Ask your team to choose another reviewer.",
  cannot_answer:
    "They can’t answer now: expenses are turned off, or they can’t open this work any more. Nothing was saved. You can still approve or decline it.",
};

const cardPaymentBody = z.looseObject({
  paidBy: z.literal("organization_card"),
});

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listSubmittedExpenses(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound("Expenses weren’t found.");
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.submitted_expenses.read",
        result.cause,
        "The expenses couldn’t be read. Try again.",
      );
    }

    const answer: SubmittedExpensesAnswer = result.answer;

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "expenses.review", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const body = await ensureJsonBody(request);

    const result = await (cardPaymentBody.safeParse(body).success
      ? service.disputeExpensePayer(body)
      : service.decideExpense(body));

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(
        "This expense wasn’t found. Reload the page and try again.",
      );
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", "Check your answers, then try again.");
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Somebody already decided about this expense, or the person changed it. Nothing was saved. Look at what it says now.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        result.reason,
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    if (result.outcome === "blocked") {
      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "admin.field_accounts.submitted_expenses.decide",
        result.cause,
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "expenses.review", roleClasses: ["staff"] },
);
