"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useMemo } from "react";
import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";
import { crmTaskPageSchema } from "../types/crm-tasks";
import type {
  CrmTaskFilters,
  CrmTaskListResponse,
  CrmTaskRow,
  CrmTaskScope,
  CrmTaskSort,
} from "../types/crm-tasks";

export const ADMIN_CRM_TASKS_QUERY_KEY = ["admin", "crm", "tasks"] as const;

export interface CrmTaskListQuery {
  scope: CrmTaskScope;
  sort: CrmTaskSort;
  filters: CrmTaskFilters;
  search: string;
  after: string | null;
}

const WINDOW_PAGES = 20;

interface PagePosition {
  after: string | null;
  earlier: (string | null)[];
}

async function readTasks(
  path: string,
  signal: AbortSignal,
): Promise<CrmTaskListResponse> {
  const response = await ownApiFetch(`/api/admin/crm/tasks${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM tasks (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return crmTaskPageSchema.parse(await response.json());
}

function displayError(error: Error | null) {
  return error instanceof SyntaxError || error instanceof z.ZodError
    ? new Error("We couldn’t read the tasks. Try again.", { cause: error })
    : error;
}

function pagePath(
  { scope, search, sort, filters }: CrmTaskListQuery,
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

function withPositions(data: InfiniteData<CrmTaskListResponse, PagePosition>) {
  const first = data.pageParams[0];
  const full = data.pages.length >= WINDOW_PAGES;

  return {
    pages: data.pages,
    pageStarts: data.pageParams.map(({ after }) => after),
    earlier: first?.earlier ?? [],
    nextWindow: full ? (data.pages.at(-1)?.nextCursor ?? null) : null,
  };
}

const taskListKey = (query: CrmTaskListQuery) =>
  [...ADMIN_CRM_TASKS_QUERY_KEY, "listing", query] as const;

export function useCrmTasks(
  query: CrmTaskListQuery,
  earlier: (string | null)[] = [],
) {
  const queryClient = useQueryClient();
  const queryKey = taskListKey(query);
  const first: PagePosition = { after: query.after, earlier };

  const result = useInfiniteQuery({
    ...useListLoadOptions(ADMIN_CRM_TASKS_QUERY_KEY),
    queryKey,
    initialPageParam: first,
    gcTime: query.after ? 0 : undefined,
    select: withPositions,
    queryFn: async ({ pageParam, signal }) =>
      await readTasks(pagePath(query, pageParam.after), signal),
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

  const listKey = pagePath(
    query,
    data ? (data.pageStarts[0] ?? null) : query.after,
  );

  const { rows, cursors } = useMemo(() => {
    const seen = new Set<string>();
    const loaded: CrmTaskRow[] = [];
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
    tableError: displayError(failure.blocking),
    refreshError: displayError(failure.retained),
  };
}
