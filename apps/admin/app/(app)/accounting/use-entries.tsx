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
import { ENTRIES_QUERY_KEY, loadEntries, loadEntry } from "./accounting-api";
import { useChange } from "./use-change";

import { ENTRY_CHANGED } from "@asym/api/admin/accounting/entries-answer";
import type { EntryPosted } from "@asym/api/admin/accounting/entries-answer";
import type { EntriesScope, EntryFilters } from "./accounting-api";
import type { Attempts, ChangeTitles } from "./use-change";

export function useEntries(scope: EntriesScope, filters: EntryFilters) {
  const query = useInfiniteQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "list", scope, filters],
    queryFn: ({ pageParam, signal }) =>
      loadEntries(scope, filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: ({ more, entries }) =>
      more ? entries.at(-1)?.entryId : undefined,
    placeholderData: keepPreviousData,
    retry: false,
  });

  return {
    first: query.data?.pages[0] ?? null,
    entries: query.data?.pages.flatMap((page) => page.entries) ?? [],
    failed: query.isError && !query.isFetchNextPageError,
    olderFailed: query.isFetchNextPageError,
    changing: query.isPlaceholderData,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function useEntry(scope: EntriesScope, entryId: string) {
  const { data, isError, refetch } = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "entry", scope, entryId],
    queryFn: ({ signal }) => loadEntry(scope, entryId, signal),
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
  retrying = false,
  retry,
}: {
  titles: { loading: string; failed: string; old: string };
  shown: boolean;
  failed: boolean;
  retrying?: boolean;
  retry: () => void;
}) {
  if (failed) {
    return (
      <Alert variant={shown ? "warning" : "destructive"}>
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{shown ? titles.old : titles.failed}</AlertTitle>
        <AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={retrying}
            focusableWhenDisabled
          >
            {retrying ? "Loading…" : "Try again"}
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

export const LoadingChoice = ({ title }: { title: string }) => (
  <p role="status" className="text-sm text-muted-foreground">
    {title}…
  </p>
);

export function unansweredPostings<
  Body extends { previewSha256: string },
>(): Attempts<Body> {
  const kept = new Map<string, { commandId: string; unsure: boolean }>();

  const keyOf = ({ previewSha256: _, ...asked }: Body) => JSON.stringify(asked);

  const attemptOf = (change: Body) => {
    const key = keyOf(change);

    const attempt = kept.get(key) ?? {
      commandId: crypto.randomUUID(),
      unsure: false,
    };

    kept.set(key, attempt);

    return attempt;
  };

  return {
    next: attemptOf,
    lose: (change) => {
      kept.set(keyOf(change), { ...attemptOf(change), unsure: true });
    },
    forget: (change) => {
      kept.delete(keyOf(change));
    },
  };
}

export interface PostingRules<Body> {
  send: (body: Body, commandId: string) => Promise<EntryPosted>;
  titles: ChangeTitles;
}

export const usePosting = <Body,>(
  { send, titles }: PostingRules<Body>,
  heading: RefObject<HTMLHeadingElement | null>,
  onPosted: (posted: EntryPosted) => void,
  unanswered: Attempts<Body>,
) =>
  useChange<Body, null, EntryPosted>(
    {
      latest: () => null,
      fateOf: () => "unknown",
      titlesOf: () => titles,
      overtaken: ENTRY_CHANGED,
      send: async (change, commandId) => {
        const posted = await send(change, commandId);
        unanswered.forget(change);

        return posted;
      },
    },
    null,
    heading,
    (posted) => {
      if (posted) {
        onPosted(posted);
      }
    },
    unanswered,
  );
