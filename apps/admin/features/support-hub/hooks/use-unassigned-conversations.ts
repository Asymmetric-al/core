"use client";

import { supportUnassignedConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import type { SupportConversation } from "@asym/database/hooks";
import { readKeptLoad } from "@asym/database/load-failure";
import { useInfiniteQuery } from "@tanstack/react-query";
import * as React from "react";
import type { z } from "zod";

import { useSupportReadOptions } from "./use-support-read";
import { supportInboxGet, supportInboxRefresh } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import type { SupportConversationFilter } from "../lib/selectors";

const UNASSIGNED_PATH = "/api/admin/support/conversations/unassigned";

interface UnassignedFilter extends Partial<
  Pick<SupportConversationFilter, "assignee" | "labelSlugs" | "q" | "status">
> {
  inboxId?: string | null;
}

type UnassignedPage = z.output<typeof supportUnassignedConversationsAnswer>;

export type UnassignedCounts = Pick<UnassignedPage, "total" | "byStatus">;

export interface LoadedConversations {
  loaded: number;
  total: number;
}

export interface UnassignedConversations {
  data: SupportConversation[];
  counts: UnassignedCounts | null;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  refetch: () => Promise<SupportReadOutcome>;
  isPaged: boolean;
  hasMore: boolean;
  isFetching: boolean;
  isLoadingMore: boolean;
  loadMoreFailed: boolean;
  loadMore: () => Promise<LoadedConversations | null>;
}

const NONE: UnassignedCounts = {
  total: 0,
  byStatus: { open: 0, pending: 0, snoozed: 0 },
};

function toSearch({
  inboxId,
  labelSlugs = [],
  q = "",
  status = "all",
}: UnassignedFilter) {
  const search = new URLSearchParams();
  const term = q.trim();

  if (status !== "all") {
    search.set("status", status);
  }

  if (inboxId) {
    search.set("inboxId", inboxId);
  }

  for (const slug of [...labelSlugs].sort()) {
    search.append("label", slug);
  }

  if (term) {
    search.set("q", term);
  }

  return search.toString();
}

function toPath(search: string, cursor: string) {
  const params = new URLSearchParams(search);

  if (cursor) {
    params.set("cursor", cursor);
  }

  return params.size > 0 ? `${UNASSIGNED_PATH}?${params}` : UNASSIGNED_PATH;
}

const rowsOf = (pages: UnassignedPage[] | undefined) =>
  pages?.flatMap((page) => page.conversations) ?? [];

function countsOf(page: UnassignedPage | undefined): UnassignedCounts | null {
  return page ? { total: page.total, byStatus: page.byStatus } : null;
}

export function useUnassignedConversations(
  filter: UnassignedFilter = {},
): UnassignedConversations {
  const { assignee = "", status } = filter;
  const search = toSearch(filter);

  const canMatch =
    status !== "resolved" && (assignee === "" || assignee === "unassigned");

  const { meta, ...options } = useSupportReadOptions(
    supportHubQueryKeys.conversations,
  );

  const query = useInfiniteQuery({
    queryKey: supportHubQueryKeys.unassigned(search),
    queryFn: async (context) =>
      await supportInboxGet(
        context,
        toPath(search, context.pageParam),
        supportUnassignedConversationsAnswer,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    enabled: canMatch,
    ...options,
    ...supportInboxRefresh,
    meta: { withdrawWithList: meta.withdrawOnRefusal },
  });

  const load = readKeptLoad(query);
  const pages = canMatch ? load.data?.pages : undefined;
  const data = React.useMemo(() => rowsOf(pages), [pages]);
  const isReady = !canMatch || pages !== undefined;
  const loadMoreFailed = query.isFetchNextPageError && pages !== undefined;
  const isError = canMatch && query.isError && !loadMoreFailed;

  return {
    data,
    counts: canMatch ? countsOf(pages?.at(-1)) : NONE,
    isLoading: !isReady && !isError,
    isReady,
    isError,
    isStale: isError && isReady,
    refetch: async () =>
      canMatch ? await query.refetch() : { isError: false },
    isPaged: canMatch && (query.hasNextPage || (pages?.length ?? 0) > 1),
    hasMore: canMatch && query.hasNextPage,
    isFetching: query.isFetching,
    isLoadingMore: query.isFetchingNextPage,
    loadMoreFailed,
    loadMore: async () => {
      const next = await query.fetchNextPage();
      const total = next.data?.pages.at(-1)?.total;

      return next.isError || total === undefined
        ? null
        : { loaded: rowsOf(next.data?.pages).length, total };
    },
  };
}
