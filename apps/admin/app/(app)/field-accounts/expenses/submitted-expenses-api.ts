import {
  expenseDecidedSchema,
  submittedExpensesAnswerSchema,
} from "@asym/api/field-accounts/expenses/claim-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

const ROUTE = "/api/admin/field-accounts/expenses";

export const SUBMITTED_EXPENSES_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "submitted-expenses",
] as const;

const FIRST_PAGE: string | null = null;

function loadSubmittedExpenses(before: string | null, signal?: AbortSignal) {
  const query = before ? `?${new URLSearchParams({ before })}` : "";

  return readRoute(
    () => ownApiFetch(`${ROUTE}${query}`, { signal }),
    submittedExpensesAnswerSchema,
    {
      refused: "The expenses couldn’t be read.",
      unread: "The expenses couldn’t be read.",
    },
  );
}

export function useSubmittedExpenses() {
  return useInfiniteQuery({
    queryKey: SUBMITTED_EXPENSES_QUERY_KEY,
    initialPageParam: FIRST_PAGE,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, typeof FIRST_PAGE>) =>
      loadSubmittedExpenses(pageParam, signal),
    getNextPageParam: (page) =>
      page.hasMore ? page.expenses.at(-1)?.submissionId : undefined,
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

export type ExpenseDecisionChange = { submissionId: string } & (
  | { disposition: "approved" }
  | { disposition: "needs_information" | "rejected"; note: string }
  | {
      claimId: string;
      version: number;
      paidBy: "organization_card";
      status: "posted";
      currency: string;
      amountMinor: number;
    }
);

export function decideExpense(
  command: ExpenseDecisionChange & { commandId: string },
) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    expenseDecidedSchema,
    {
      refused: "Nothing was saved.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
}
