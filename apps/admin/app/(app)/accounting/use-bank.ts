"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { BANK_QUERY_KEY, changeBank, loadBank } from "./bank-api";
import { CHANGE_TITLES } from "./bank-words";
import { useChange } from "./use-change";

import { BANK_CHANGED } from "@asym/api/admin/accounting/bank-answer";
import type {
  BankChange,
  BankChanged,
  BankFilters,
  BankPlace,
} from "./bank-api";
import type { ChangeRules } from "./use-change";

export function useBank(legalEntityId: string, filters: BankFilters) {
  const query = useInfiniteQuery({
    queryKey: [...BANK_QUERY_KEY, legalEntityId, filters],
    queryFn: ({ pageParam, signal }) =>
      loadBank(legalEntityId, filters, pageParam, signal),
    initialPageParam: null as BankPlace | null,
    getNextPageParam: ({ hasMore, observations }) => {
      const last = observations.at(-1);

      return hasMore && last
        ? { beforeDate: last.bankDate, beforeId: last.observationId }
        : undefined;
    },
    placeholderData: keepPreviousData,
    retry: false,
  });

  return {
    first: query.data?.pages[0] ?? null,
    observations: query.data?.pages.flatMap((page) => page.observations) ?? [],
    failed: query.isError && !query.isFetchNextPageError,
    olderFailed: query.isFetchNextPageError,
    changing: query.isPlaceholderData,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

const EVERYTHING: BankFilters = {};

export function useBankStatus(legalEntityId: string) {
  const { first, failed } = useBank(legalEntityId, EVERYTHING);

  const unread = failed ? "Couldn’t check" : "Checking…";

  if (!first) {
    return { status: unread, filesCanBeAdded: false };
  }

  return {
    status: first.accounts.length > 0 ? "Set up" : "Not set up yet",
    filesCanBeAdded: !failed && first.filesCanBeAdded,
  };
}

const RULES: ChangeRules<BankChange, null, BankChanged> = {
  send: changeBank,
  latest: () => null,
  fateOf: () => "unknown",
  titlesOf: ({ kind }) => CHANGE_TITLES[kind],
  overtaken: BANK_CHANGED,
  repeatable: true,
};

export const useBankChange = (
  heading: RefObject<HTMLHeadingElement | null>,
  onChanged: (changed: BankChanged) => void,
) =>
  useChange<BankChange, null, BankChanged>(RULES, null, heading, (changed) => {
    if (changed) {
      onChanged(changed);
    }
  });
