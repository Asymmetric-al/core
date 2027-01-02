"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { runDetached } from "../_lib/route-guards";
import { NAMED_QUERY_KEY, loadNamedChoices } from "./named-entries-api";

import type { EntriesScope } from "./accounting-api";

export function useGiftParts(
  scope: EntriesScope,
  entryId: string,
  enabled: boolean,
) {
  const { data, isError, refetch } = useQuery({
    queryKey: [...NAMED_QUERY_KEY, "parts", scope, entryId],
    queryFn: ({ signal }) => loadNamedChoices(scope, { entryId }, signal),
    enabled,
    retry: false,
  });

  return {
    parts: data?.parts ?? [],
    failed: isError,
    retry: () => runDetached(refetch()),
  };
}

export function useHistoryGifts(scope: EntriesScope) {
  const query = useInfiniteQuery({
    queryKey: [...NAMED_QUERY_KEY, "gifts", scope],
    queryFn: ({ pageParam, signal }) =>
      loadNamedChoices(
        scope,
        pageParam === null ? null : { afterGiftId: pageParam },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextGiftId }) => nextGiftId ?? undefined,
    retry: false,
  });

  return {
    feeFunds: query.data?.pages[0]?.feeFunds ?? [],
    feeFundId: query.data?.pages[0]?.feeFundId ?? null,
    gifts: query.data?.pages.flatMap(({ gifts }) => gifts) ?? [],
    shown: query.data !== undefined,
    failed: query.isError && !query.isFetchNextPageError,
    moreFailed: query.isFetchNextPageError,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}
