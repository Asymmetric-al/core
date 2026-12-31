"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";
import { runDetached } from "../detached";
import { readLoadFailure, useListLoadOptions } from "../load-failure";

const WINDOW_PAGES = 20;

export interface CrmKeysetPagePosition {
  after: string | null;
  earlier: (string | null)[];
}

export interface CrmKeysetPage<TRow extends { id: string }> {
  rows: TRow[];
  nextCursor: string | null;
}

export interface CrmKeysetPathQuery {
  scope: string;
  search: string;
  sort: { field: string; dir: string };
  filters: unknown;
}

export function crmKeysetPagePath(
  { scope, search, sort, filters }: CrmKeysetPathQuery,
  after: string | null,
) {
  const params = new URLSearchParams({
    scope,
    limit: "50",
    sort: sort.field,
    dir: sort.dir,
    filter: JSON.stringify(filters),
  });

  if (search) {
    params.set("q", search);
  }

  if (after) {
    params.set("after", after);
  }

  return `?${params}`;
}

function withPositions<
  TRow extends { id: string },
  TPage extends CrmKeysetPage<TRow>,
>(data: InfiniteData<TPage, CrmKeysetPagePosition>) {
  const first = data.pageParams[0];
  const full = data.pages.length >= WINDOW_PAGES;

  return {
    pages: data.pages,
    pageStarts: data.pageParams.map(({ after }) => after),
    earlier: first?.earlier ?? [],
    nextWindow: full ? (data.pages.at(-1)?.nextCursor ?? null) : null,
  };
}

export function useCrmKeysetList<
  TRow extends { id: string },
  TPage extends CrmKeysetPage<TRow>,
>({
  rootKey,
  queryKey,
  after,
  earlier,
  pathFor,
  fetchPage,
  formatError,
}: {
  rootKey: readonly unknown[];
  queryKey: QueryKey;
  after: string | null;
  earlier: (string | null)[];
  pathFor: (cursor: string | null) => string;
  fetchPage: (path: string, signal: AbortSignal) => Promise<TPage>;
  formatError: (error: Error | null) => Error | null;
}) {
  const queryClient = useQueryClient();
  const first: CrmKeysetPagePosition = { after, earlier };

  const result = useInfiniteQuery({
    ...useListLoadOptions(rootKey),
    queryKey,
    initialPageParam: first,
    gcTime: after ? 0 : undefined,
    select: withPositions<TRow, TPage>,
    queryFn: async ({ pageParam, signal }) =>
      await fetchPage(pathFor(pageParam.after), signal),
    getNextPageParam: (last, pages) =>
      last.nextCursor && pages.length < WINDOW_PAGES
        ? { after: last.nextCursor, earlier: [] }
        : undefined,
    getPreviousPageParam: (_first, pages, position) =>
      position.earlier.length && pages.length < WINDOW_PAGES
        ? {
            after: position.earlier.at(-1) ?? null,
            earlier: position.earlier.slice(0, -1),
          }
        : undefined,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const data = result.data;
  const listKey = pathFor(data ? (data.pageStarts[0] ?? null) : after);

  const { rows, cursors } = useMemo(() => {
    const seen = new Set<string>();
    const loaded: TRow[] = [];
    const positions: (string | null)[] = [];

    for (const [index, page] of (data?.pages ?? []).entries()) {
      for (const row of page.rows) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          loaded.push(row);
          positions.push(data?.pageStarts[index] ?? null);
        }
      }
    }

    return { rows: loaded, cursors: positions };
  }, [data]);

  const failure = readLoadFailure(result.error, { hasRows: rows.length > 0 });

  const loadMore = () => {
    if (result.hasNextPage && !result.isFetching && !failure.blocking) {
      runDetached(result.fetchNextPage({ cancelRefetch: false }));
    }
  };

  const loadEarlier = () => {
    if (result.hasPreviousPage && !result.isFetching && !failure.blocking) {
      runDetached(
        (async () => {
          const fetched = await result.fetchPreviousPage({
            cancelRefetch: false,
          });

          const pages = fetched.data?.pages;
          const starts = fetched.data?.pageStarts;

          if (
            !fetched.isError &&
            pages &&
            starts &&
            pages.length > 1 &&
            pages[0]?.nextCursor !== starts[1]
          ) {
            await queryClient.refetchQueries({
              queryKey,
              exact: true,
              type: "active",
            });
          }
        })(),
      );
    }
  };

  const onRefresh = async () => {
    await result.refetch();
  };

  const retryPreviousOrRefresh = result.isFetchPreviousPageError
    ? loadEarlier
    : () => runDetached(onRefresh());

  const retryFailedPage = result.isFetchNextPageError
    ? loadMore
    : retryPreviousOrRefresh;

  return {
    rows: failure.blocking ? [] : rows,
    listKey,
    dataUpdatedAt: result.dataUpdatedAt,
    hasMore: result.hasNextPage,
    hasEarlier: result.hasPreviousPage,
    earlier: data?.earlier ?? earlier,
    pageStarts: data?.pageStarts ?? [],
    nextWindow: data?.nextWindow ?? null,
    cursorFor: (index: number) => cursors[index] ?? null,
    loadMore,
    loadEarlier,
    onRefresh,
    onRetry: failure.blocking
      ? () => runDetached(onRefresh())
      : retryFailedPage,
    isFetchingMore: result.isFetchingNextPage,
    isUpdating: result.isFetching && !result.isFetchingNextPage,
    isLoading: result.isPending,
    tableError: formatError(failure.blocking),
    refreshError: formatError(failure.retained),
  };
}
