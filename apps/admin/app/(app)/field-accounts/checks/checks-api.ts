import {
  integrityCasesAnswerSchema,
  integrityRepairedSchema,
} from "@asym/api/field-accounts/checks/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

import type { Command } from "../saving";
import type { IntegrityList } from "@asym/api/field-accounts/checks/answer";

const ROUTE = "/api/admin/field-accounts/checks";

export const ACCOUNT_CHECKS_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "account-checks",
] as const;

const FROM_THE_START: string | null = null;

export function useAccountChecks(list: IntegrityList) {
  return useInfiniteQuery({
    queryKey: [...ACCOUNT_CHECKS_QUERY_KEY, list],
    initialPageParam: FROM_THE_START,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, string | null>) => {
      const query = new URLSearchParams({ list });

      if (pageParam) {
        query.set("before", pageParam);
      }

      return readRoute(
        () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
        integrityCasesAnswerSchema,
        {
          refused: "The account checks couldn’t be read.",
          unread: "The account checks couldn’t be read.",
        },
      );
    },
    getNextPageParam: ({ cases, hasMore }) =>
      hasMore ? cases.at(-1)?.id : undefined,
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

export type AccountChecks = ReturnType<typeof useAccountChecks>;

export type Addition = { caseId: string; expectedVersion: number };

export const addMissing = (command: Addition & Command) =>
  writeRoute(
    () =>
      ownApiFetch(`${ROUTE}/repair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    integrityRepairedSchema,
    {
      refused: "Nothing was added.",
      unknown: "You can try again: it won’t be added twice.",
    },
  );
