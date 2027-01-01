import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type {
  ExpenseProgramAnswer,
  ExpenseProgramBlock,
} from "./program-answer";

const BLOCKED: Record<ExpenseProgramBlock, string> = {
  not_available_yet:
    "Not available yet. Expenses can be turned on once an approved expense also lowers the support balance. Nothing was saved.",
  time_zone_missing:
    "This legal entity has no time zone yet. An administrator can choose one under Administration, Payment accounts. Then try again.",
  currency_not_confirmed:
    "No currency is confirmed for this legal entity yet. Create its first support assignment under Field Accounts, then try again.",
  starts_too_early: "The first day has passed. Choose today or a later day.",
  already_off: "Expenses are already off. Nothing changed.",
  reviewer_not_eligible:
    "This person can’t review expenses for this legal entity. Choose another person.",
  reviewer_could_claim:
    "This person takes part in work here themselves. Another person must review.",
};

const NOT_FOUND = "Expenses weren’t found.";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readExpenseProgram(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.expense_program.read",
        result.cause,
        "The expense setup couldn’t be read. Try again.",
      );
    }

    const answer: ExpenseProgramAnswer = result.answer;

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "expenses.manage_program", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.saveExpenseProgram(
      await ensureJsonBody(request),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NOT_FOUND);
    }

    if (result.outcome === "invalid") {
      return refuse(400, "invalid", "Check your answers, then try again.");
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "Somebody changed this setup in the meantime. Nothing was saved. Look at what it says now, then try again.",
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
        "admin.field_accounts.expense_program.save",
        result.cause,
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "expenses.manage_program", roleClasses: ["staff"] },
);
