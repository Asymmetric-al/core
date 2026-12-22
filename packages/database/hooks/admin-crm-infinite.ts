"use client";

import { useLiveQuery } from "@tanstack/react-db";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import * as React from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorBody } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";

import { ADMIN_CRM_RECORDS_QUERY_KEY } from "./admin-crm-detail";
import { readListFilter, readTextFilter } from "./column-filters";
import { useGridStaging } from "./use-grid-staging";

import type { CrmGridRow } from "@asym/database/types";
import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";

const recordSchema = z.looseObject({
  id: z.string(),
  recordType: z.string().nullable(),
  displayName: z.string().nullable(),
  title: z.string().nullable(),
  primaryOrganization: z.string().nullable(),
  primaryContactLine: z.string().nullable(),
  location: z.string().nullable(),
  lifecycleStatus: z.string().nullable(),
  lastGiftAt: z.string().nullable(),
  lifetimeGiving: z.number(),
  fundsGivenToSummary: z.string().nullable(),
  lastTouchAt: z.string().nullable(),
  nextTaskSummary: z.string().nullable(),
  portalAccessLabel: z.enum(["linked", "none"]),
  linkedAuthUserId: z.string().nullable(),
  tags: z.array(z.string()),
  assignedMissionaryName: z.string().nullable(),
  ownerAssignmentId: z.string().nullish(),
  avatarUrl: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  notesPreview: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<CrmGridRow>;

const recordsSchema = z.array(recordSchema);

const pageSchema = z.looseObject({
  rows: z.array(recordSchema.partial().required({ id: true })),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  limit: z.number().optional(),
  sort: z
    .looseObject({ field: z.string(), direction: z.enum(["asc", "desc"]) })
    .optional(),
  filters: z
    .looseObject({
      recordTypes: z.array(z.string()),
      lifecycleStatuses: z.array(z.string()),
      tags: z.array(z.string()),
      hasPortal: z.boolean().nullable(),
    })
    .optional(),
});

const CRM_QUERY_KEY = [...ADMIN_CRM_RECORDS_QUERY_KEY, "infinite"] as const;

type CrmLoadedRow = {
  id: string;
  record: Pick<CrmGridRow, "id"> & Partial<CrmGridRow>;
  sortPosition: number;
};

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

function mapSortField(sorting: SortingState) {
  const primary = sorting[0];

  if (!primary) {
    return { dir: "desc" as const, sort: "updatedAt" };
  }

  switch (primary.id) {
    case "displayName": {
      return { dir: primary.desc ? "desc" : "asc", sort: "name" };
    }

    case "recordType": {
      return { dir: primary.desc ? "desc" : "asc", sort: "recordType" };
    }

    case "lifecycleStatus": {
      return { dir: primary.desc ? "desc" : "asc", sort: "lifecycleStatus" };
    }

    case "lifetimeGiving": {
      return { dir: primary.desc ? "desc" : "asc", sort: "lifetimeGiving" };
    }

    case "lastGiftAt": {
      return { dir: primary.desc ? "desc" : "asc", sort: "lastGiftAt" };
    }

    case "lastTouchAt": {
      return { dir: primary.desc ? "desc" : "asc", sort: "updatedAt" };
    }

    case "createdAt": {
      return { dir: primary.desc ? "desc" : "asc", sort: "createdAt" };
    }

    default: {
      return { dir: primary.desc ? "desc" : "asc", sort: "updatedAt" };
    }
  }
}

function buildCrmSearchParams({
  columnFilters,
  sorting,
  after,
}: {
  columnFilters: ColumnFiltersState;
  sorting: SortingState;
  after?: string | null;
}) {
  const searchParams = new URLSearchParams();
  const sort = mapSortField(sorting);

  searchParams.set("limit", "50");
  searchParams.set("sort", sort.sort);
  searchParams.set("dir", sort.dir);

  const nameSearch = readTextFilter(columnFilters, "displayName")?.trim();

  if (nameSearch !== undefined && nameSearch !== "") {
    searchParams.set("q", nameSearch);
  }

  for (const recordType of readListFilter(columnFilters, "recordType")) {
    searchParams.append("recordType", recordType);
  }

  for (const status of readListFilter(columnFilters, "lifecycleStatus")) {
    searchParams.append("status", status);
  }

  for (const tag of readListFilter(columnFilters, "tags")) {
    searchParams.append("tag", tag);
  }

  const portal = readListFilter(columnFilters, "portalAccessLabel");

  if (portal.length === 1) {
    const [choice] = portal;

    if (choice === "linked") {
      searchParams.set("hasPortal", "true");
    } else if (choice === "none") {
      searchParams.set("hasPortal", "false");
    }
  }

  if (after) {
    searchParams.set("after", after);
  }

  return searchParams;
}

async function fetchCrmPage({
  after,
  columnFilters,
  signal,
  sorting,
}: {
  after?: string | null;
  columnFilters: ColumnFiltersState;
  signal: AbortSignal;
  sorting: SortingState;
}) {
  const searchParams = buildCrmSearchParams({
    columnFilters,
    sorting,
    after,
  });

  const response = await ownApiFetch(`/api/admin/crm/records?${searchParams}`, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    const { error } = await readErrorBody(response);

    throw Object.assign(
      new Error(
        error === undefined || error === ""
          ? `Failed to load CRM records (${response.status})`
          : error,
      ),
      { status: response.status },
    );
  }

  return pageSchema.parse(await response.json());
}

const NO_CRM_ROWS: CrmGridRow[] = [];

export function useAdminCrmRecordsInfiniteGrid(
  options: {
    /** First filters, e.g. restored from the page address. */
    initialColumnFilters?: ColumnFiltersState;
    initialSorting?: SortingState;
  } = {},
) {
  const [sorting, setSorting] = React.useState<SortingState>(
    () => options.initialSorting ?? [{ id: "lastTouchAt", desc: true }],
  );

  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    () => options.initialColumnFilters ?? [],
  );

  const debouncedFilters = useDebouncedValue(columnFilters, 250);

  const collectionFingerprint = React.useMemo(
    () => JSON.stringify({ filters: debouncedFilters, sorting }),
    [debouncedFilters, sorting],
  );

  // While useLiveQuery stays mounted, one Collection ID may name only one
  // Collection, so clearing back to an earlier fingerprint needs a fresh ID.
  const loadedCollection = useGridStaging<CrmLoadedRow>(collectionFingerprint);

  const loadedRowsQuery = useLiveQuery((q) =>
    q
      .from({ row: loadedCollection })
      .select(({ row }) => row)
      .orderBy(({ row }) => row.sortPosition, "asc"),
  );

  const infiniteQuery = useInfiniteQuery({
    ...useListLoadOptions(ADMIN_CRM_RECORDS_QUERY_KEY),
    queryKey: [...CRM_QUERY_KEY, { filters: debouncedFilters, sorting }],
    initialPageParam: null,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, string | null>) =>
      fetchCrmPage({
        after: pageParam,
        columnFilters: debouncedFilters,
        signal,
        sorting,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    placeholderData: (previousData) => previousData,
    maxPages: 8,
  });

  const flattenedRows = React.useMemo(() => {
    let offset = 0;

    return (infiniteQuery.data?.pages ?? []).flatMap((page) => {
      const mappedRows = page.rows.map((row, index) => ({
        id: row.id,
        record: row,
        sortPosition: offset + index,
      }));

      offset += page.rows.length;

      return mappedRows;
    });
  }, [infiniteQuery.data?.pages]);

  React.useEffect(() => {
    // Reconcile against the Collection itself, not a rendered snapshot, so a
    // replayed effect (StrictMode, remount over cached pages) stays harmless.
    const nextIds = new Set(flattenedRows.map((row) => row.id));

    const removedIds = [...loadedCollection.keys()].filter(
      (id) => !nextIds.has(id),
    );

    if (removedIds.length > 0) {
      loadedCollection.delete(removedIds);
    }

    for (const nextRow of flattenedRows) {
      if (!loadedCollection.has(nextRow.id)) {
        loadedCollection.insert(nextRow);
        continue;
      }

      loadedCollection.update(nextRow.id, (draft) => {
        Object.assign(draft, nextRow);
      });
    }
  }, [flattenedRows, loadedCollection]);

  const grid = React.useMemo(() => {
    const rows = (loadedRowsQuery.data ?? []).map(
      ({ id: _id, sortPosition: _sortPosition, record, ...metadata }) => ({
        ...record,
        ...metadata,
      }),
    );

    const complete = recordsSchema.safeParse(rows);

    return complete.success
      ? { rows: complete.data, hasIncompleteRows: false as const }
      : { rows, hasIncompleteRows: true as const };
  }, [loadedRowsQuery.data]);

  const failure = readLoadFailure(infiniteQuery.error, {
    hasRows: flattenedRows.length > 0,
  });

  const shownGrid =
    failure.blocking || !infiniteQuery.data
      ? { rows: NO_CRM_ROWS, hasIncompleteRows: false as const }
      : grid;

  const { refetch: refetchRecords } = infiniteQuery;

  const refresh = React.useCallback(async () => {
    await refetchRecords();
  }, [refetchRecords]);

  const loadMore = () => {
    if (infiniteQuery.hasNextPage && !infiniteQuery.isFetchingNextPage) {
      runDetached(infiniteQuery.fetchNextPage());
    }
  };

  return {
    columnFilters,
    hasMore: infiniteQuery.hasNextPage ?? false,
    isError: failure.blocking !== null,
    isFetchingMore: infiniteQuery.isFetchingNextPage,
    isLoading: infiniteQuery.isPending && shownGrid.rows.length === 0,
    loadMore,
    onFiltersChange: setColumnFilters,
    onRefresh: refresh,
    onRetry: infiniteQuery.isFetchNextPageError
      ? loadMore
      : () => runDetached(infiniteQuery.refetch()),
    onSortingChange: setSorting,
    ...shownGrid,
    refreshError: failure.retained,
    sorting,
    tableError: failure.blocking,
  };
}
