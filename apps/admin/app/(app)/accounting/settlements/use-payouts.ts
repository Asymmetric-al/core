"use client";

import type { PayoutDetail } from "@asym/api/admin/accounting/payouts-answer";
import { useListLoadOptions } from "@asym/database/load-failure";
import { useInfiniteQuery } from "@tanstack/react-query";

import { runDetached } from "../../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY, isNoAccess } from "../accounting-api";
import {
  PAYOUTS_QUERY_KEY,
  PayoutNotFoundError,
  loadPayout,
  loadPayouts,
} from "./payouts-api";

import type { PayoutsPlace } from "./payouts-api";

const listKey = (legalEntityId: string) =>
  [...PAYOUTS_QUERY_KEY, "list", legalEntityId] as const;

function usePayoutLoadOptions(legalEntityId: string) {
  const list = useListLoadOptions(listKey(legalEntityId), 0);
  const doorway = useListLoadOptions(ACCOUNTING_QUERY_KEY, 0);

  return {
    retry: list.retry,
    meta: {
      ...list.meta,
      withdrawWithList: doorway.meta.withdrawOnRefusal,
    },
  };
}

export function usePayouts(legalEntityId: string) {
  const query = useInfiniteQuery({
    queryKey: listKey(legalEntityId),
    queryFn: ({ pageParam, signal }) =>
      loadPayouts(legalEntityId, pageParam, signal),
    initialPageParam: null as PayoutsPlace | null,
    getNextPageParam: ({ hasMore, payouts }) => {
      const last = payouts.at(-1);

      return hasMore && last
        ? { beforeCreatedAt: last.createdAt, beforePayoutId: last.payoutId }
        : undefined;
    },
    ...usePayoutLoadOptions(legalEntityId),
  });

  const refused = isNoAccess(query.error);
  const pages = refused ? [] : (query.data?.pages ?? []);
  const olderFailed = query.isFetchNextPageError && pages.length > 0;

  return {
    readings: pages.at(-1)?.readings ?? null,
    payouts: pages.flatMap((page) => page.payouts),
    failed: query.isError && !olderFailed,
    olderFailed,
    more: query.hasNextPage && !refused,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => {
      if (!query.isFetchingNextPage) {
        runDetached(query.fetchNextPage({ cancelRefetch: false }));
      }
    },
    retrying: query.isRefetching,
    retry: () => runDetached(query.refetch({ cancelRefetch: false })),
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

function summary(detail: PayoutDetail) {
  const { composition } = detail;

  return (
    composition &&
    JSON.stringify({
      ...composition,
      transactions: undefined,
      nextAfter: undefined,
    })
  );
}

function changedSinceFirst(pages: (PayoutDetail | null)[]) {
  const first = pages[0];
  const last = pages.at(-1);

  return (
    last === null ||
    (pages.length > 1 && first && last
      ? summary(first) !== summary(last)
      : false)
  );
}

export function usePayout(legalEntityId: string, payoutId: string) {
  const query = useInfiniteQuery({
    queryKey: [...PAYOUTS_QUERY_KEY, "payout", legalEntityId, payoutId],
    queryFn: ({ pageParam, signal }) =>
      loadPayout(legalEntityId, payoutId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page, pages) =>
      changedSinceFirst(pages)
        ? undefined
        : (page?.composition?.nextAfter ?? undefined),
    ...usePayoutLoadOptions(legalEntityId),
  });

  const pages = query.data?.pages ?? [];
  const changed = changedSinceFirst(pages);
  const shown = changed ? pages.slice(0, -1) : pages;
  const latest = pages.at(-1);
  const displayed = shown.at(-1) ?? null;
  const moreFailed = query.isFetchNextPageError && pages.length > 0;

  const detail =
    changed && latest && displayed
      ? { ...latest, composition: displayed.composition }
      : displayed;

  return {
    detail,
    transactions: shown.flatMap(
      (page) => page?.composition?.transactions ?? [],
    ),
    changed,
    unknown:
      query.error instanceof PayoutNotFoundError || isNoAccess(query.error),
    failed: query.isError && !moreFailed,
    moreFailed,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage || (changed && query.isRefetching),
    loadMore: () => {
      if (!query.isFetchingNextPage) {
        runDetached(query.fetchNextPage({ cancelRefetch: false }));
      }
    },
    retrying: query.isRefetching,
    retry: () => runDetached(query.refetch({ cancelRefetch: false })),
  };
}
