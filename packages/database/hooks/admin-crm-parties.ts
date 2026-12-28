"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import type { z } from "zod";
import { useMemo } from "react";
import { ownApiFetch } from "@asym/database/own-api";
import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";
import { partyFacetsSchema, partyPageSchema } from "../types/crm-parties";
import type {
  PartyFilters,
  PartyScope,
  PartySort,
  PartyListRow,
  PartyListResponse,
} from "../types/crm-parties";
import { ADMIN_CRM_RECORDS_QUERY_KEY } from "./admin-crm-detail";

export interface PartyListQuery {
  scope: PartyScope;
  sort: PartySort;
  filters: PartyFilters;
  search: string;
  after: string | null;
}

interface PagePosition {
  after: string | null;
  earlier: (string | null)[];
}

async function readParties<T>(
  schema: z.ZodType<T>,
  path: string,
  signal: AbortSignal,
): Promise<T> {
  const response = await ownApiFetch(`/api/admin/crm/parties${path}`, {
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
          `Failed to load CRM records (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return schema.parse(await response.json());
}

export function useCrmPartyFacets(scope: PartyScope) {
  return useQuery({
    ...useListLoadOptions(ADMIN_CRM_RECORDS_QUERY_KEY),
    queryKey: [...ADMIN_CRM_RECORDS_QUERY_KEY, "facets", scope],
    queryFn: async ({ signal }) =>
      await readParties(partyFacetsSchema, `/facets?scope=${scope}`, signal),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

function pagePath(
  { scope, search, sort, filters }: PartyListQuery,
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

function withPositions(data: InfiniteData<PartyListResponse, PagePosition>) {
  return data.pages.map((page, index) => ({
    rows: page.rows,
    after: data.pageParams[index]?.after ?? null,
  }));
}

export function useCrmParties(query: PartyListQuery) {
  const first: PagePosition = { after: query.after, earlier: [] };
  const listKey = pagePath(query, query.after);

  const result = useInfiniteQuery({
    ...useListLoadOptions(ADMIN_CRM_RECORDS_QUERY_KEY),
    queryKey: [...ADMIN_CRM_RECORDS_QUERY_KEY, "listing", query],
    initialPageParam: first,
    maxPages: 20,
    select: withPositions,
    queryFn: async ({ pageParam, signal }) =>
      await readParties(
        partyPageSchema,
        pagePath(query, pageParam.after),
        signal,
      ),
    getNextPageParam: (last, _pages, position) =>
      last.nextCursor
        ? {
            after: last.nextCursor,
            earlier: [...position.earlier, position.after],
          }
        : undefined,
    getPreviousPageParam: (_first, _pages, { earlier }) =>
      earlier.length
        ? { after: earlier.at(-1) ?? null, earlier: earlier.slice(0, -1) }
        : undefined,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const data = result.data;

  const { rows, cursors } = useMemo(() => {
    const seen = new Set<string>();
    const loaded: PartyListRow[] = [];
    const positions: (string | null)[] = [];

    for (const page of data ?? []) {
      for (const row of page.rows) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          loaded.push(row);
          positions.push(page.after);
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
      runDetached(result.fetchPreviousPage({ cancelRefetch: false }));
    }
  };

  const onRefresh = async () => {
    await result.refetch();
  };

  const retryPreviousOrRefresh = result.isFetchPreviousPageError
    ? loadEarlier
    : () => runDetached(onRefresh());

  return {
    rows: failure.blocking ? [] : rows,
    listKey,
    dataUpdatedAt: result.dataUpdatedAt,
    hasMore: result.hasNextPage,
    hasEarlier: result.hasPreviousPage,
    cursorFor: (index: number) => cursors[index] ?? null,
    loadMore,
    loadEarlier,
    onRefresh,
    onRetry: result.isFetchNextPageError ? loadMore : retryPreviousOrRefresh,
    isFetchingMore: result.isFetchingNextPage,
    isUpdating: result.isFetching && !result.isFetchingNextPage,
    isLoading: result.isPending,
    tableError: failure.blocking,
    refreshError: failure.retained,
  };
}
