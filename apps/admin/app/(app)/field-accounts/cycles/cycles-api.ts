import {
  supportCadenceChosenSchema,
  supportCycleClosedSchema,
  supportCyclesAnswerSchema,
  supportStatementsAnswerSchema,
} from "@asym/api/field-accounts/cycles/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

import type { Command } from "../saving";
import type {
  SupportCadence,
  SupportCycleScope,
  SupportCyclesAnswer,
} from "@asym/api/field-accounts/cycles/answer";

const ROUTE = "/api/admin/field-accounts/cycles";

export const SUPPORT_CYCLES_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "support-cycles",
] as const;

export type ScopeChoice = Pick<SupportCycleScope, "legalEntityId" | "currency">;

type Page = Partial<ScopeChoice> & { before?: string };

const FRESH = {
  gcTime: 0,
  retry: false,
  staleTime: 0,
  refetchOnWindowFocus: true,
} as const;

const olderThan = ({
  scope,
  closed,
  hasMore,
}: SupportCyclesAnswer): Page | undefined => {
  const last = closed.at(-1);

  return hasMore && scope && last
    ? {
        legalEntityId: scope.legalEntityId,
        currency: scope.currency,
        before: String(last.review.number),
      }
    : undefined;
};

export function useSupportCycles(chosen: ScopeChoice | null) {
  const firstPage: Page = chosen
    ? { legalEntityId: chosen.legalEntityId, currency: chosen.currency }
    : {};

  return useInfiniteQuery({
    queryKey: [
      ...SUPPORT_CYCLES_QUERY_KEY,
      "of",
      chosen?.legalEntityId ?? null,
      chosen?.currency ?? null,
    ],
    initialPageParam: firstPage,
    queryFn: ({ pageParam, signal }: QueryFunctionContext<QueryKey, Page>) => {
      const query = new URLSearchParams(pageParam);

      return readRoute(
        () =>
          ownApiFetch(query.size > 0 ? `${ROUTE}?${query}` : ROUTE, { signal }),
        supportCyclesAnswerSchema,
        {
          refused: "The support cycles couldn’t be read.",
          unread: "The support cycles couldn’t be read.",
        },
      );
    },
    getNextPageParam: olderThan,
    placeholderData: (before) => before,
    ...FRESH,
  });
}

const FIRST_LINE: string | null = null;

export function useStatements(
  { legalEntityId, currency }: ScopeChoice,
  number: number,
) {
  return useInfiniteQuery({
    queryKey: [
      ...SUPPORT_CYCLES_QUERY_KEY,
      "statements",
      legalEntityId,
      currency,
      number,
    ],
    initialPageParam: FIRST_LINE,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, string | null>) => {
      const query = new URLSearchParams({
        legalEntityId,
        currency,
        number: String(number),
      });

      if (pageParam) {
        query.set("after", pageParam);
      }

      return readRoute(
        () => ownApiFetch(`${ROUTE}/statements?${query}`, { signal }),
        supportStatementsAnswerSchema,
        {
          refused: "The accounts of this cycle couldn’t be read.",
          unread: "The accounts of this cycle couldn’t be read.",
        },
      );
    },
    getNextPageParam: (page) =>
      page.hasMore ? page.statements.at(-1)?.fieldAccountId : undefined,
    ...FRESH,
  });
}

export type Reviewed = ScopeChoice & { number: number; reviewedSha256: string };

export type CadenceChoice = {
  cadence: SupportCadence;
  expectedVersion: number;
};

const post = (path: string, command: (Reviewed | CadenceChoice) & Command) =>
  ownApiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });

export const closeCycle = (command: Reviewed & Command) =>
  writeRoute(() => post(`${ROUTE}/close`, command), supportCycleClosedSchema, {
    refused: "Nothing was closed.",
    unknown: "You can try again: it won’t be closed twice.",
  });

export const chooseCadence = (command: CadenceChoice & Command) =>
  writeRoute(
    () => post(`${ROUTE}/cadence`, command),
    supportCadenceChosenSchema,
    {
      refused: "Nothing was changed.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
