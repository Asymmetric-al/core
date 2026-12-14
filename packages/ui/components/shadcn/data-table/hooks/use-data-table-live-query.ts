"use client";

import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
// Sanctioned boundary exception (see ../tanstack.ts): devtools adapter only.
import { useTanStackTableDevtools } from "@tanstack/react-table-devtools";
import * as React from "react";

import { useNotifyingState } from "./use-notifying-state";
import { runDetached } from "../../../../lib/detached";
import { isObjectValue } from "../../../../lib/guards";
import { createEmptyFilterState } from "../filters/types";
import { createAdvancedFilterFn } from "../filters/use-advanced-filter";
import { readRowField } from "../row-field";
import { dataTableFeatures, useTable } from "../tanstack";
import type {
  ColumnFiltersState,
  SortingState,
  PaginationState,
  RowData,
  RowSelectionState,
  Table,
  VisibilityState,
  ColumnDef,
  TableOptions,
} from "../tanstack";

import type {
  AdvancedFilterState,
  FilterFieldDefinition,
} from "../filters/types";
import type {
  Context,
  GetResult,
  InitialQueryBuilder,
  QueryBuilder,
} from "@tanstack/db";

type LiveQueryRow<TContext extends Context> = Extract<
  GetResult<TContext>,
  RowData
>;

function isLiveQueryRow<TContext extends Context>(
  result: GetResult<TContext>,
): result is LiveQueryRow<TContext> {
  return isObjectValue(result);
}

function liveQueryRows<TContext extends Context>(
  data: GetResult<TContext>[] | GetResult<TContext> | undefined,
): LiveQueryRow<TContext>[] {
  if (data === undefined) {
    return [];
  }

  const results = Array.isArray(data) ? data : [data];

  return results.filter(isLiveQueryRow<TContext>);
}

interface UseDataTableWithLiveQueryOptions<
  TData extends RowData,
  TContext extends Context,
> {
  columns: ColumnDef<TData>[];
  queryBuilder: (q: InitialQueryBuilder) => QueryBuilder<TContext>;
  queryKey?: readonly string[];
  advancedFilterFields?: FilterFieldDefinition[];
  initialState?: {
    pagination?: PaginationState;
    sorting?: SortingState;
    columnFilters?: ColumnFiltersState;
    columnVisibility?: VisibilityState;
    rowSelection?: RowSelectionState;
    advancedFilter?: AdvancedFilterState;
  };
  enableRowSelection?: boolean;
  enableMultiRowSelection?: boolean;
  enableSorting?: boolean;
  enableFiltering?: boolean;
  enablePagination?: boolean;
  pageSize?: number;
  getRowId?: (row: TData) => string;
  /**
   * Unique TanStack Table devtools `key`. When set, the table registers with
   * TanStack Devtools (development builds only; the adapter no-ops in
   * production).
   */
  devtoolsKey?: string;
  onRowSelectionChange?: (selection: RowSelectionState) => void;
  onSortingChange?: (sorting: SortingState) => void;
  onFiltersChange?: (filters: ColumnFiltersState) => void;
  onAdvancedFilterChange?: (filter: AdvancedFilterState) => void;
}

interface UseDataTableWithLiveQueryReturn<TData extends RowData> {
  table: Table<TData>;
  data: TData[];
  isLoading: boolean;
  error: Error | null;
  rowSelection: RowSelectionState;
  setRowSelection: React.Dispatch<React.SetStateAction<RowSelectionState>>;
  sorting: SortingState;
  setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
  columnFilters: ColumnFiltersState;
  setColumnFilters: React.Dispatch<React.SetStateAction<ColumnFiltersState>>;
  columnVisibility: VisibilityState;
  setColumnVisibility: React.Dispatch<React.SetStateAction<VisibilityState>>;
  pagination: PaginationState;
  setPagination: React.Dispatch<React.SetStateAction<PaginationState>>;
  advancedFilter: AdvancedFilterState;
  setAdvancedFilter: React.Dispatch<React.SetStateAction<AdvancedFilterState>>;
  totalRows: number;
  selectedRows: TData[];
  clearSelection: () => void;
  refetch: () => void;
}

export function useDataTableWithLiveQuery<TContext extends Context = Context>({
  columns,
  queryBuilder,
  queryKey,
  initialState = {},
  enableRowSelection = true,
  enableMultiRowSelection = true,
  enableSorting = true,
  enableFiltering = true,
  enablePagination = true,
  pageSize = 10,
  getRowId,
  devtoolsKey,
  onRowSelectionChange,
  onSortingChange,
  onFiltersChange,
  onAdvancedFilterChange,
}: UseDataTableWithLiveQueryOptions<
  LiveQueryRow<TContext>,
  TContext
>): UseDataTableWithLiveQueryReturn<LiveQueryRow<TContext>> {
  type TData = LiveQueryRow<TContext>;

  const queryClient = useQueryClient();

  const [rowSelection, setRowSelection] = useNotifyingState<RowSelectionState>(
    initialState.rowSelection ?? {},
    onRowSelectionChange,
  );

  const [columnVisibility, setColumnVisibility] =
    React.useState<VisibilityState>(initialState.columnVisibility ?? {});

  const [columnFilters, setColumnFilters] =
    useNotifyingState<ColumnFiltersState>(
      initialState.columnFilters ?? [],
      onFiltersChange,
    );

  const [sorting, setSorting] = useNotifyingState<SortingState>(
    initialState.sorting ?? [],
    onSortingChange,
  );

  const [pagination, setPagination] = React.useState<PaginationState>(
    initialState.pagination ?? { pageIndex: 0, pageSize },
  );

  const [advancedFilter, setAdvancedFilter] =
    useNotifyingState<AdvancedFilterState>(
      initialState.advancedFilter ?? createEmptyFilterState(),
      onAdvancedFilterChange,
    );

  // `readonly string[]` from `queryKey` is not inferred as `unknown[]`; without a mutable
  // dependency array TypeScript falls through to later `useLiveQuery` overloads and errors.
  const deps: unknown[] =
    queryKey !== undefined && queryKey.length > 0 ? [...queryKey] : [];

  const liveQueryResult = useLiveQuery(queryBuilder, deps);

  const rawData = React.useMemo(
    () => liveQueryRows<TContext>(liveQueryResult.data),
    [liveQueryResult.data],
  );

  const isLoading =
    (liveQueryResult as { status?: string })?.status === "pending";

  const error = React.useMemo(
    () => (liveQueryResult.isError ? new Error("Query error") : null),
    [liveQueryResult.isError],
  );

  const advancedFilterFn = React.useMemo(() => {
    if (advancedFilter.conditions.length === 0) {
      return null;
    }

    return createAdvancedFilterFn<TData>(advancedFilter);
  }, [advancedFilter]);

  const filteredData = React.useMemo(() => {
    if (!advancedFilterFn) {
      return rawData;
    }

    return rawData.filter((row) => advancedFilterFn(row, readRowField));
  }, [rawData, advancedFilterFn]);

  const tableOptions: TableOptions<TData> = {
    features: dataTableFeatures,
    // Keep disabled client processing skipped with the shared row-model slots.
    manualFiltering: !enableFiltering,
    manualSorting: !enableSorting,
    manualPagination: !enablePagination,
    data: filteredData,
    columns,
    // Devtools identity: registration is skipped unless a key exists.
    key: devtoolsKey,
    state: {
      sorting,
      columnVisibility,
      rowSelection,
      columnFilters,
      pagination,
    },
    enableRowSelection,
    enableMultiRowSelection,
    enableSorting,
    getRowId,
    onRowSelectionChange: setRowSelection,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: setPagination,
  };

  const table = useTable(tableOptions);

  // Called unconditionally (hooks rules); `enabled` gates the registration,
  // and the adapter exports a no-op outside development builds.
  useTanStackTableDevtools(table, { enabled: Boolean(devtoolsKey) });

  const selectedRows = React.useMemo(
    () => table.getFilteredSelectedRowModel().rows.map((row) => row.original),
    [table],
  );

  const clearSelection = React.useCallback(() => {
    setRowSelection({});
  }, [setRowSelection]);

  const refetch = React.useCallback(() => {
    if (queryKey !== undefined && queryKey.length > 0) {
      runDetached(queryClient.invalidateQueries({ queryKey: [...queryKey] }));
    }
  }, [queryClient, queryKey]);

  return {
    table,
    data: filteredData,
    isLoading,
    error,
    rowSelection,
    setRowSelection,
    sorting,
    setSorting,
    columnFilters,
    setColumnFilters,
    columnVisibility,
    setColumnVisibility,
    pagination,
    setPagination,
    advancedFilter,
    setAdvancedFilter,
    totalRows: filteredData.length,
    selectedRows,
    clearSelection,
    refetch,
  };
}
