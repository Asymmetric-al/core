import {
  expenseProgramAnswerSchema,
  expenseProgramSavedSchema,
} from "@asym/api/field-accounts/expenses/program-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type { ExpenseProgramAnswer } from "@asym/api/field-accounts/expenses/program-answer";

export const EXPENSE_PROGRAM_QUERY_KEY = [
  "admin",
  "field-accounts",
  "expense-program",
] as const;

export const expenseProgramQueryKey = (legalEntityId: string | null) =>
  [...EXPENSE_PROGRAM_QUERY_KEY, legalEntityId] as const;

const ROUTE = "/api/admin/field-accounts/expense-program";

export type ExpenseProgramChange = { legalEntityId: string } & (
  | {
      state: "on";
      startsOn: string;
      reviewerId: string;
      expectedTimeZone: string;
      expectedCurrency: string;
    }
  | { state: "off" }
);

export type ExpenseProgramCommand = ExpenseProgramChange & {
  expectedVersion: number;
  commandId: string;
};

export function loadExpenseProgram(
  legalEntityId: string | null,
  signal?: AbortSignal,
): Promise<ExpenseProgramAnswer> {
  const query = legalEntityId
    ? `?${new URLSearchParams({ legalEntityId })}`
    : "";

  return readRoute(
    () => ownApiFetch(`${ROUTE}${query}`, { signal }),
    expenseProgramAnswerSchema,
    {
      refused: "The expense setup couldn’t be read.",
      unread: "The expense setup couldn’t be read.",
    },
  );
}

export function saveExpenseProgram(command: ExpenseProgramCommand) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    expenseProgramSavedSchema,
    {
      refused: "Nothing was saved.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
}

const staleSchema = z.object({ code: z.literal("stale") });

export function isStale(error: Error | null) {
  return (
    error instanceof RefusedWriteError &&
    staleSchema.safeParse(error.payload).success
  );
}
