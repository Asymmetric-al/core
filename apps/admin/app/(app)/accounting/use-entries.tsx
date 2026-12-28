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
import type { EntriesScope, EntryFilters, EntryToPost } from "./accounting-api";
import type { Attempts, ChangeRules } from "./use-change";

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

const keyOf = ({ legalEntityId, entry }: EntryToPost) =>
  JSON.stringify([legalEntityId, entry]);

export function unansweredPostings(): Attempts<EntryToPost> {
  const kept = new Map<string, { commandId: string; unsure: boolean }>();

  const attemptOf = (change: EntryToPost) => {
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

const RULES = {
  latest: () => null,
  fateOf: () => "unknown",
  titlesOf: () => ({
    refused: "The entry wasn’t posted",
    lost: "The entry isn’t confirmed",
    saved: "The entry was posted",
  }),
  overtaken: ENTRY_CHANGED,
} satisfies Omit<ChangeRules<EntryToPost, null, EntryPosted>, "send">;

export const usePosting = (
  heading: RefObject<HTMLHeadingElement | null>,
  onPosted: (posted: EntryPosted) => void,
  unanswered: Attempts<EntryToPost>,
) =>
  useChange<EntryToPost, null, EntryPosted>(
    {
      ...RULES,
      send: async (change, commandId) => {
        const posted = await postEntry(change, commandId);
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
