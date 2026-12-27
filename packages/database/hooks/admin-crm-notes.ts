"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import * as React from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";

import { useCrmNoteSubmission } from "./crm-note-submission";
import { useShownListKey } from "./use-shown-list-key";

import type { CrmNoteRow, CrmNoteSortField } from "@asym/database/types";
import type { SortingState } from "@tanstack/react-table";

const noteSchema = z.looseObject({
  id: z.string(),
  tenantId: z.string(),
  title: z.string(),
  body: z.string(),
  bodyPreview: z.string(),
  authorName: z.string(),
  linkedRecordId: z.string().nullable(),
  linkedRecordLabel: z.string().nullable(),
  linkedRecordType: z.string().nullable(),
  visibility: z.enum(["standard", "restricted"]),
  source: z.literal("local"),
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<CrmNoteRow>;

const notesSchema = z.array(noteSchema);

const pageSchema = z.looseObject({
  mode: z.literal("local"),
  configured: z.boolean(),
  missing: z.array(z.string()),
  rows: z.array(noteSchema.partial().required({ id: true })),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  totalCount: z.number().optional(),
  limit: z.number().optional(),
  sort: z
    .looseObject({
      field: z.enum(["updatedAt", "createdAt", "title"]),
      direction: z.enum(["asc", "desc"]),
    })
    .optional(),
  filters: z.looseObject({ search: z.string().nullable() }).optional(),
  rollback: z.looseObject({ existingCrmPath: z.literal("/crm") }).optional(),
});

const CRM_NOTES_QUERY_KEY = ["admin", "crm", "notes"] as const;

function useDebouncedValue<T>(value: T, delayMs: number) {
  const [debouncedValue, setDebouncedValue] = React.useState(value);

  React.useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedValue(value);
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [delayMs, value]);

  return debouncedValue;
}

type CrmNoteSortOrder = {
  dir: "asc" | "desc";
  sort: CrmNoteSortField;
};

function mapSortField(sorting: SortingState): CrmNoteSortOrder {
  const primary = sorting[0];

  if (!primary) {
    return { dir: "desc", sort: "updatedAt" };
  }

  switch (primary.id) {
    case "title": {
      return { dir: primary.desc ? "desc" : "asc", sort: "title" };
    }

    case "createdAt": {
      return { dir: primary.desc ? "desc" : "asc", sort: "createdAt" };
    }

    default: {
      return { dir: primary.desc ? "desc" : "asc", sort: "updatedAt" };
    }
  }
}

function buildNotesSearchParams({
  after,
  search,
  sorting,
}: {
  after: string | null;
  search: string;
  sorting: SortingState;
}) {
  const searchParams = new URLSearchParams();
  const sort = mapSortField(sorting);

  searchParams.set("limit", "50");

  if (after) {
    searchParams.set("after", after);
  }

  searchParams.set("sort", sort.sort);
  searchParams.set("dir", sort.dir);

  if (search.trim()) {
    searchParams.set("q", search.trim());
  }

  return searchParams;
}

async function fetchCrmNotes({
  after,
  search,
  signal,
  sorting,
}: {
  after: string | null;
  search: string;
  signal: AbortSignal;
  sorting: SortingState;
}) {
  const searchParams = buildNotesSearchParams({ after, search, sorting });

  const response = await ownApiFetch(`/api/admin/crm/notes?${searchParams}`, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM notes (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return pageSchema.parse(await response.json());
}

const NO_NOTES: CrmNoteRow[] = [];

export function useAdminCrmNotesGrid() {
  const queryClient = useQueryClient();
  const [search, setSearch] = React.useState("");

  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "updatedAt", desc: true },
  ]);

  const debouncedSearch = useDebouncedValue(search, 250);

  const queryKey = [
    ...CRM_NOTES_QUERY_KEY,
    { search: debouncedSearch, sorting },
  ];

  // Pages follow the API's cursor so the grid can continue past the first
  // 50 notes ("Load more").
  const notesQuery = useInfiniteQuery({
    ...useListLoadOptions(CRM_NOTES_QUERY_KEY),
    queryKey,
    queryFn: ({
      signal,
      pageParam,
    }: QueryFunctionContext<QueryKey, string | null>) =>
      fetchCrmNotes({
        after: pageParam,
        search: debouncedSearch,
        signal,
        sorting,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    gcTime: 5 * 60 * 1000,
    placeholderData: (previousData) => previousData,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const createMutation = useCrmNoteSubmission<{
    body: string;
    title: string;
  }>({
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: CRM_NOTES_QUERY_KEY,
      });
    },
  });

  const listKey = useShownListKey(queryKey, notesQuery.isPlaceholderData);
  const firstPage = notesQuery.data?.pages[0];

  const grid = React.useMemo(() => {
    const notes = (notesQuery.data?.pages ?? []).flatMap((page) => page.rows);
    const complete = notesSchema.safeParse(notes);

    return complete.success
      ? { notes: complete.data, hasIncompleteRows: false as const }
      : { notes, hasIncompleteRows: true as const };
  }, [notesQuery.data]);

  const failure = readLoadFailure(notesQuery.error, {
    hasRows: grid.notes.length > 0,
  });

  const shownGrid = failure.blocking
    ? { notes: NO_NOTES, hasIncompleteRows: false as const }
    : grid;

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = notesQuery;

  const isUpdating = notesQuery.isPlaceholderData || search !== debouncedSearch;

  const loadMore = React.useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isUpdating) {
      runDetached(fetchNextPage());
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isUpdating]);

  return {
    clearPendingNote: createMutation.clearPending,
    configured: firstPage?.configured ?? true,
    createNote: createMutation.mutateAsync,
    createNoteError:
      createMutation.error instanceof Error ? createMutation.error : null,
    isCreatingNote: createMutation.isPending,
    dataUpdatedAt: notesQuery.dataUpdatedAt,
    hasMore: hasNextPage,
    isFetchingMore: isFetchingNextPage,
    isLoading: notesQuery.isPending,
    isUpdating,
    listKey,
    loadMore,
    missing: firstPage?.missing ?? [],
    mode: firstPage?.mode ?? "local",
    ...shownGrid,
    onRefresh: notesQuery.refetch,
    onSearchChange: setSearch,
    onRetry: notesQuery.isFetchNextPageError
      ? loadMore
      : () => runDetached(notesQuery.refetch()),
    onSortingChange: setSorting,
    rollback: firstPage?.rollback,
    search,
    sorting,
    refreshError: failure.retained,
    tableError: failure.blocking,
    totalCount: failure.blocking
      ? null
      : (notesQuery.data?.pages.at(-1)?.totalCount ?? null),
  };
}
