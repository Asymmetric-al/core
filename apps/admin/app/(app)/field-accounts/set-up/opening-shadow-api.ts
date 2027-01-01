import {
  openingShadowProgressSchema,
  openingShadowSchema,
  openingShadowStartedSchema,
} from "@asym/api/field-accounts/opening-shadow/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

export type OpeningScope = { legalEntityId: string; currency: string };

const ROUTE = "/api/admin/field-accounts/opening-shadow";

const UNREAD = "The comparison couldn’t be read.";

const FIRST_PAGE: string | null = null;

export const openingShadowQueryKey = ({
  legalEntityId,
  currency,
}: OpeningScope) =>
  [
    ...FIELD_ACCOUNTS_QUERY_KEY,
    "opening-shadow",
    legalEntityId,
    currency,
  ] as const;

export function useOpeningShadow(scope: OpeningScope) {
  return useInfiniteQuery({
    queryKey: openingShadowQueryKey(scope),
    initialPageParam: FIRST_PAGE,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, typeof FIRST_PAGE>) => {
      const query = new URLSearchParams(scope);

      if (pageParam) {
        query.set("after", pageParam);
      }

      return readRoute(
        () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
        openingShadowSchema,
        { refused: UNREAD, unread: UNREAD },
      );
    },
    getNextPageParam: ({ shadow }) =>
      shadow?.result?.hasMoreAccounts
        ? shadow.result.accounts.at(-1)?.id
        : undefined,
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

const posted = (body: string) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body,
});

export type StartComparison = { manifestId: string; expectedVersion: number };

export const startComparison = (
  command: OpeningScope & StartComparison & { commandId: string },
) =>
  writeRoute(
    () => ownApiFetch(ROUTE, posted(JSON.stringify(command))),
    openingShadowStartedSchema,
    {
      refused: "Nothing was started. Reload the page, then compare again.",
      unknown: "Try again: it won’t start twice.",
    },
  );

export const continueComparison = (
  command: OpeningScope & { shadowId: string },
) =>
  writeRoute(
    () => ownApiFetch(`${ROUTE}/continue`, posted(JSON.stringify(command))),
    openingShadowProgressSchema,
    {
      refused: "What is done so far is kept. Reload the page to go on.",
      unknown:
        "What is done so far is kept. Continue the comparison: no gift is counted twice.",
    },
  );
