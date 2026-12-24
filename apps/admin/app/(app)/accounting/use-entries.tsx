"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ENTRIES_QUERY_KEY,
  loadEntries,
  loadEntry,
  postEntry,
} from "./accounting-api";
import { useChange } from "./use-change";

import { ENTRY_CHANGED } from "@asym/api/admin/accounting/entries-answer";
import type { EntryPosted } from "@asym/api/admin/accounting/entries-answer";
import type { EntryFilters, EntryToPost } from "./accounting-api";
import type { ChangeRules } from "./use-change";

export function useEntries(filters: EntryFilters) {
  const query = useInfiniteQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "list", filters],
    queryFn: ({ pageParam, signal }) => loadEntries(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: ({ more, entries }) =>
      more ? entries.at(-1)?.entryId : undefined,
    placeholderData: keepPreviousData,
    retry: false,
  });

  return {
    first: query.data?.pages[0] ?? null,
    entries: query.data?.pages.flatMap((page) => page.entries) ?? [],
    failed: query.isError,
    changing: query.isPlaceholderData,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function useEntry(entryId: string) {
  const { data, isError, refetch } = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "entry", entryId],
    queryFn: ({ signal }) => loadEntry(entryId, signal),
    retry: false,
  });

  return {
    entry: data ?? null,
    failed: isError,
    retry: () => runDetached(refetch()),
  };
}

export function ReadingStatus({
  titles,
  shown,
  failed,
  retry,
}: {
  titles: { loading: string; failed: string; old: string };
  shown: boolean;
  failed: boolean;
  retry: () => void;
}) {
  if (failed) {
    return (
      <Alert variant={shown ? "warning" : "destructive"}>
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{shown ? titles.old : titles.failed}</AlertTitle>
        <AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return shown ? null : (
    <div role="status" aria-label={titles.loading}>
      <Skeleton className="h-40 rounded-lg" />
    </div>
  );
}

const RULES: ChangeRules<EntryToPost, null, EntryPosted> = {
  send: postEntry,
  latest: () => null,
  fateOf: () => "unknown",
  titlesOf: () => ({
    refused: "The entry wasn’t posted",
    lost: "The entry isn’t confirmed",
    saved: "The entry was posted",
  }),
  overtaken: ENTRY_CHANGED,
};

export const usePosting = (
  heading: RefObject<HTMLHeadingElement | null>,
  onPosted: (posted: EntryPosted) => void,
) =>
  useChange(RULES, null, heading, (posted) => {
    if (posted) {
      onPosted(posted);
    }
  });
