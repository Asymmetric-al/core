"use client";

import { useInfiniteQuery } from "@tanstack/react-query";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../accounting-api";
import {
  PAYOUTS_QUERY_KEY,
  PayoutChangedError,
  loadPayout,
  loadPayouts,
} from "./payouts-api";

import type { PayoutsPlace } from "./payouts-api";

export function usePayouts(legalEntityId: string) {
  const query = useInfiniteQuery({
    queryKey: [...PAYOUTS_QUERY_KEY, "list", legalEntityId],
    queryFn: ({ pageParam, signal }) =>
      loadPayouts(legalEntityId, pageParam, signal),
    initialPageParam: null as PayoutsPlace | null,
    getNextPageParam: ({ hasMore, payouts }) => {
      const last = payouts.at(-1);

      return hasMore && last
        ? { beforeCreatedAt: last.createdAt, beforePayoutId: last.payoutId }
        : undefined;
    },
    retry: false,
  });

  return {
    readings: query.data?.pages[0]?.readings ?? null,
    payouts: query.data?.pages.flatMap((page) => page.payouts) ?? [],
    failed: query.isError && !query.isFetchNextPageError,
    olderFailed: query.isFetchNextPageError,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function usePayoutsStatus(legalEntityId: string) {
  const { readings, failed } = usePayouts(legalEntityId);

  if (readings?.length === 0) {
    return "Not read yet";
  }

  if (!readings) {
    return failed ? "Couldn’t check" : "Checking…";
  }

  if (readings.some(({ failure }) => failure !== null)) {
    return "Last reading not complete";
  }

  if (readings.some(({ completeUntil }) => completeUntil === null)) {
    return "Not all read yet";
  }

  return readings.some(({ livemode }) => livemode)
    ? "Read by Asym"
    : "Only test payments read";
}

export function usePayout(legalEntityId: string, payoutId: string) {
  const query = useInfiniteQuery({
    queryKey: [...PAYOUTS_QUERY_KEY, "payout", legalEntityId, payoutId],
    queryFn: ({ pageParam, signal }) =>
      loadPayout(legalEntityId, payoutId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: ({ composition }) => composition?.nextAfter ?? undefined,
    retry: false,
  });

  const pages = query.data?.pages ?? [];
  const changed = query.error instanceof PayoutChangedError;

  return {
    detail: pages[0] ?? null,
    transactions: pages.flatMap(
      ({ composition }) => composition?.transactions ?? [],
    ),
    changed,
    unknown: isNoAccess(query.error),
    failed: query.isError && !query.isFetchNextPageError && !changed,
    moreFailed: query.isFetchNextPageError && !changed,
    more: query.hasNextPage && !changed,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}
