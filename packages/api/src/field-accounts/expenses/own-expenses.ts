import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type { Json } from "@asym/database/types";
import type { ExpenseClaimBlock, OwnExpensesAnswer } from "./claim-answer";

const BLOCKED: Record<ExpenseClaimBlock, string> = {
  expenses_are_off:
    "Your organization has turned expenses off. Nothing was saved. Ask your finance team.",
  day_is_ahead:
    "This day hasn’t begun for your organization yet. Correct it, or save this once that day has begun.",
  other_currency:
    "You can only enter expenses in the currency shown here for now. Reload the page and try again.",
  day_is_not_covered:
    "Expenses weren’t turned on yet on the day you paid. Your expense is saved, but it can’t be sent here. Ask your finance team.",
  nobody_can_review:
    "Your expense is saved, but nobody can review it right now. Ask your finance team to choose another reviewer, then send it again.",
  already_sent:
    "This expense was already sent, so it can’t be put away. Nothing changed.",
  paid_by_card:
    "Your organization’s card paid for some or all of this. Your expense is saved, but it can’t be sent with this amount. Change it to only what you paid yourself.",
};

const NOT_FOUND = "This expense wasn’t found. Reload the page and try again.";

const actionSchema = z.looseObject({
  action: z.enum(["save", "send", "put_away"]),
});

function expenseView(headers: Headers) {
  const view = headers.get("x-asym-expense-view");

  if (view === "entry") {
    return headers.get("x-asym-expense-list") === "history"
      ? "history-entry"
      : "entry";
  }

  return view === "history" ? "history" : "legacy";
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const view = expenseView(request.headers);

    const result = await service.listOwnExpenses(
      scopeOf(request.nextUrl.searchParams),
      view,
    );

    if (result.outcome === "unavailable") {
      return failed(
        "missionary.expenses.read",
        result.cause,
        "Your expenses couldn’t be read. Try again.",
      );
    }

    const headers =
      view === "history" || view === "history-entry"
        ? { ...NO_STORE, "x-asym-expense-list": "history" }
        : NO_STORE;

    if (result.outcome === "offered") {
      return NextResponse.json({ state: "offered" }, { headers });
    }

    const answer: OwnExpensesAnswer =
      result.outcome === "found" ? result.answer : { state: "not_found" };

    return NextResponse.json(answer, { headers });
  },
  { capability: "expenses.submit_own", roleClasses: ["missionary"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const body = await ensureJsonBody(request);
    const asked = actionSchema.safeParse(body);

    if (!asked.success) {
      return refuse(400, "invalid", "Check your answers, then try again.");
    }

    const { action, ...rest } = asked.data;
    const input = z.json().parse(rest) satisfies Json;

    const result = await {
      save: () => service.saveOwnExpense(input),
      send: () => service.sendOwnExpense(input),
      put_away: () => service.putAwayOwnExpense(input),
    }[action]();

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
        "This expense was changed in the meantime, maybe in another tab. Nothing was saved. Look at what it says now, then try again.",
      );
    }

    if (result.outcome === "semantic_conflict") {
      return refuse(
        409,
        result.reason,
        action === "save"
          ? "An earlier try was saved after all, so this one wasn’t. Go back to your list and change the expense there."
          : "This request was already used for something else. Reload the page and try again.",
      );
    }

    if (result.outcome === "blocked") {
      return refuse(409, result.reason, BLOCKED[result.reason]);
    }

    if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
      return failed(
        "missionary.expenses.save",
        result.cause,
        action === "send"
          ? "We couldn’t confirm that this was sent. Try again: it won’t be sent twice."
          : "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "expenses.submit_own", roleClasses: ["missionary"] },
);
