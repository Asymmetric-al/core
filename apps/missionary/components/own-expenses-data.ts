"use client";

import {
  ownExpensesAnswerSchema,
  ownExpensesEntrySchema,
} from "@asym/api/field-accounts/expenses/claim-answer";
import { ownApiFetch } from "@asym/database/own-api";
import {
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";

import type {
  OwnExpense,
  OwnExpensesAnswer,
} from "@asym/api/field-accounts/expenses/claim-answer";
import type {
  InfiniteData,
  QueryClient,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/react-query";
import type { z } from "zod";

export const OWN_EXPENSES_ROUTE = "/api/missionary/expenses";

export const OWN_EXPENSES_KEY = ["missionary", "own-expenses"] as const;

const LIST_KEY = [...OWN_EXPENSES_KEY, "list"] as const;
const NOT_FOUND = { state: "not_found" } as const;

const historyConfirmed = new WeakSet<QueryClient>();

export class ExpenseHistoryMismatchError extends Error {
  constructor() {
    super("We couldn’t load your full expense history. Try again in a moment.");
    this.name = "ExpenseHistoryMismatchError";
  }
}

async function readExpenses<Answer>(
  schema: z.ZodType<Answer>,
  signal: AbortSignal,
  { before, headers }: { before?: string; headers?: Record<string, string> },
) {
  const response = await ownApiFetch(
    before
      ? `${OWN_EXPENSES_ROUTE}?${new URLSearchParams({ before })}`
      : OWN_EXPENSES_ROUTE,
    { method: "GET", signal, headers },
  );

  if ([401, 403, 404].includes(response.status)) {
    return null;
  }

  if (!response.ok) {
    throw new Error("We couldn’t read your expenses.");
  }

  const answer = schema.parse(await response.json());
  signal.throwIfAborted();

  return {
    answer,
    history: response.headers.get("x-asym-expense-list") === "history",
  };
}

const entryQuery = queryOptions({
  queryKey: [...OWN_EXPENSES_KEY, "entry"],
  queryFn: async ({ client, signal }) => {
    const entry = await readExpenses(ownExpensesEntrySchema, signal, {
      headers: {
        "x-asym-expense-view": "entry",
        "x-asym-expense-list": "history",
      },
    });

    if (
      entry?.history &&
      entry.answer.state === "offered" &&
      !historyConfirmed.has(client)
    ) {
      historyConfirmed.add(client);

      if (client.getQueryState(LIST_KEY)?.fetchStatus === "idle") {
        await client.invalidateQueries({ queryKey: LIST_KEY });
      }
    }

    return entry?.answer ?? NOT_FOUND;
  },
  gcTime: 0,
  retry: false,
  staleTime: 0,
});

type ExpenseHistory = (OwnExpensesAnswer & { pageCount: number }) | null;

async function readHistory({
  client,
  queryKey,
  signal,
  pageParam: limit,
}: QueryFunctionContext<QueryKey, number>): Promise<ExpenseHistory> {
  const publish = (history: ExpenseHistory) =>
    client.setQueryData<InfiniteData<ExpenseHistory, number>>(queryKey, {
      pages: [history],
      pageParams: [limit],
    });

  let readLegacyPage = false;

  const readPage = async (before?: string) => {
    try {
      const page = await readExpenses(ownExpensesAnswerSchema, signal, {
        before,
        headers: { "x-asym-expense-view": "history" },
      });

      if (!page || (page.history && page.answer.state === "not_found")) {
        return NOT_FOUND;
      }

      if (page.history) {
        historyConfirmed.add(client);
      } else if (!before && !historyConfirmed.has(client)) {
        const entry = await client.query(entryQuery);
        signal.throwIfAborted();

        if (entry.state !== "offered") {
          return NOT_FOUND;
        }
      }

      readLegacyPage ||= !page.history;

      if (readLegacyPage && historyConfirmed.has(client)) {
        throw new ExpenseHistoryMismatchError();
      }

      return page.answer;
    } catch (error) {
      signal.throwIfAborted();

      if (!before || error instanceof ExpenseHistoryMismatchError) {
        publish(null);
      }

      throw error;
    }
  };

  let expectedAssignments: string | undefined;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const expenses = new Map<string, OwnExpense>();
    let before: string | undefined;

    for (let pageCount = 1; ; pageCount += 1) {
      const result = await readPage(before);
      signal.throwIfAborted();

      if (result.state === "not_found") {
        return { ...result, pageCount };
      }

      const { assignmentRevision, ...page } = result;
      const assignments = JSON.stringify([assignmentRevision, page.choices]);
      expectedAssignments ??= assignments;

      if (assignments !== expectedAssignments) {
        publish(null);
        expectedAssignments = assignments;
        break;
      }

      for (const expense of page.expenses) {
        expenses.set(expense.claimId, expense);
      }

      before = page.hasMore ? page.expenses.at(-1)?.claimId : undefined;

      const history = { ...page, expenses: [...expenses.values()], pageCount };

      if (!before || pageCount >= limit) {
        return history;
      }

      publish(history);
    }
  }

  throw new Error("Your expense choices changed. Try again.");
}

export function useOwnExpenses() {
  const query = useInfiniteQuery({
    queryKey: LIST_KEY,
    queryFn: readHistory,
    initialPageParam: 1,
    getNextPageParam: (page) =>
      page?.state === "found" && page.hasMore ? page.pageCount + 1 : undefined,
    maxPages: 1,
    select: ({ pages }) => pages[0] ?? undefined,
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  return query;
}

export function useExpensesOffered({ enabled }: { enabled: boolean }) {
  const { data, isError } = useQuery({
    ...entryQuery,
    enabled,
    refetchOnWindowFocus: true,
  });

  return enabled && !isError && data?.state === "offered";
}
