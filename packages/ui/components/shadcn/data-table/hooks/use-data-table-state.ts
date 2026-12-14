"use client";

import * as React from "react";

import {
  mergeSearchColumnFilter,
  splitSearchColumnFilter,
} from "../data-table-search-column-bridge";
import { useDataTableUrlState } from "./use-data-table-url-state";
import { isNumeric, isObjectValue, isText } from "../../../../lib/guards";
import type { PrimitiveValue } from "../../../../lib/guards";
import { functionalUpdate } from "../tanstack";

import type {
  ColumnFiltersState,
  PaginationState,
  RowData,
  RowSelectionState,
  SortingState,
  Updater,
  VisibilityState,
} from "../tanstack";
import type {
  DataTableControlledState,
  DataTableUrlStateConfig,
} from "../types";

export interface DataTableInitialState {
  pagination?: PaginationState;
  sorting?: SortingState;
  columnFilters?: ColumnFiltersState;
  columnVisibility?: VisibilityState;
  rowSelection?: RowSelectionState;
}

export interface UseDataTableStateOptions {
  initialState?: DataTableInitialState;
  state?: DataTableControlledState;
  onPaginationChange?: (pagination: PaginationState) => void;
  onSortingChange?: (sorting: SortingState) => void;
  onFiltersChange?: (filters: ColumnFiltersState) => void;
  onColumnVisibilityChange?: (visibility: VisibilityState) => void;
  onRowSelectionChange?: (selection: RowSelectionState) => void;
  /** When set, URL sync runs only if you use `useDataTableStateWithUrl` (nuqs). */
  urlState?: DataTableUrlStateConfig;
  /** Column id for toolbar search / URL↔filter bridge. */
  searchColumnId?: string;
}

export interface UseDataTableStateReturn {
  sorting: SortingState;
  columnFilters: ColumnFiltersState;
  columnVisibility: VisibilityState;
  rowSelection: RowSelectionState;
  pagination: PaginationState;
  setSorting: (updater: Updater<SortingState>) => void;
  setColumnFilters: (updater: Updater<ColumnFiltersState>) => void;
  setColumnVisibility: (updater: Updater<VisibilityState>) => void;
  setRowSelection: (updater: Updater<RowSelectionState>) => void;
  setPagination: (updater: Updater<PaginationState>) => void;
  state: {
    sorting: SortingState;
    columnFilters: ColumnFiltersState;
    columnVisibility: VisibilityState;
    rowSelection: RowSelectionState;
    pagination: PaginationState;
  };
  handlers: {
    onSortingChange: (updater: Updater<SortingState>) => void;
    onColumnFiltersChange: (updater: Updater<ColumnFiltersState>) => void;
    onColumnVisibilityChange: (updater: Updater<VisibilityState>) => void;
    onRowSelectionChange: (updater: Updater<RowSelectionState>) => void;
    onPaginationChange: (updater: Updater<PaginationState>) => void;
  };
  getRowId: (originalRow: RowData | PrimitiveValue, index: number) => string;
  isUrlStatePending: boolean;
}

export type UseDataTableStateCoreOptions = Omit<
  UseDataTableStateOptions,
  "urlState" | "searchColumnId"
>;

export type UseDataTableStateWithUrlOptions = Omit<
  UseDataTableStateOptions,
  "urlState"
> & {
  urlState: DataTableUrlStateConfig;
};

function useEffectiveSearchColumnKey(
  urlState: DataTableUrlStateConfig | undefined,
  searchColumnId: string | undefined,
): string | undefined {
  return urlState?.searchColumnKey ?? searchColumnId;
}

/** Shared default row id when consumers do not pass `getRowId` to the table. */
export function getDefaultDataTableRowId(
  originalRow: RowData | PrimitiveValue,
  index: number,
): string {
  if (!isObjectValue(originalRow) || Array.isArray(originalRow)) {
    return String(index);
  }

  const id: unknown =
    originalRow.id ??
    originalRow.uuid ??
    originalRow._id ??
    originalRow.key ??
    originalRow.slug;

  return isText(id) || isNumeric(id) ? String(id) : String(index);
}

type TableStateSlices = {
  sorting: SortingState;
  columnFilters: ColumnFiltersState;
  columnVisibility: VisibilityState;
  rowSelection: RowSelectionState;
  pagination: PaginationState;
};

type TableStateSetters = {
  setSorting: (updater: Updater<SortingState>) => void;
  setColumnFilters: (updater: Updater<ColumnFiltersState>) => void;
  setColumnVisibility: (updater: Updater<VisibilityState>) => void;
  setRowSelection: (updater: Updater<RowSelectionState>) => void;
  setPagination: (updater: Updater<PaginationState>) => void;
};

function buildUseDataTableStateReturn(
  slices: TableStateSlices,
  setters: TableStateSetters,
  getRowId: (originalRow: RowData | PrimitiveValue, index: number) => string,
  isUrlStatePending: boolean,
): UseDataTableStateReturn {
  const { sorting, columnFilters, columnVisibility, rowSelection, pagination } =
    slices;

  const {
    setSorting,
    setColumnFilters,
    setColumnVisibility,
    setRowSelection,
    setPagination,
  } = setters;

  return {
    sorting,
    columnFilters,
    columnVisibility,
    rowSelection,
    pagination,
    setSorting,
    setColumnFilters,
    setColumnVisibility,
    setRowSelection,
    setPagination,
    state: {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
      pagination,
    },
    handlers: {
      onSortingChange: setSorting,
      onColumnFiltersChange: setColumnFilters,
      onColumnVisibilityChange: setColumnVisibility,
      onRowSelectionChange: setRowSelection,
      onPaginationChange: setPagination,
    },
    getRowId,
    isUrlStatePending,
  };
}

/**
 * Table state without nuqs / URL sync. Use from a component that does not call
 * `useDataTableUrlState`, so query hooks stay inactive when URL state is off.
 */
export function useDataTableStateCore({
  initialState,
  state,
  onPaginationChange,
  onSortingChange,
  onFiltersChange,
  onColumnVisibilityChange,
  onRowSelectionChange,
}: UseDataTableStateCoreOptions): UseDataTableStateReturn {
  const resolvedControlledState = state;

  const [internalRowSelection, setInternalRowSelection] =
    React.useState<RowSelectionState>(initialState?.rowSelection ?? {});

  const [internalColumnVisibility, setInternalColumnVisibility] =
    React.useState<VisibilityState>(initialState?.columnVisibility ?? {});

  const [internalColumnFilters, setInternalColumnFilters] =
    React.useState<ColumnFiltersState>(initialState?.columnFilters ?? []);

  const [internalSorting, setInternalSorting] = React.useState<SortingState>(
    initialState?.sorting ?? [],
  );

  const [internalPagination, setInternalPagination] =
    React.useState<PaginationState>(
      initialState?.pagination ?? {
        pageIndex: 0,
        pageSize: 10,
      },
    );

  const sorting = resolvedControlledState?.sorting ?? internalSorting;
  const pagination = resolvedControlledState?.pagination ?? internalPagination;

  const columnVisibility =
    resolvedControlledState?.columnVisibility ?? internalColumnVisibility;

  const columnFilters =
    resolvedControlledState?.columnFilters ?? internalColumnFilters;

  const rowSelection =
    resolvedControlledState?.rowSelection ?? internalRowSelection;

  const setSorting = React.useCallback(
    (updater: Updater<SortingState>) => {
      const nextSorting = functionalUpdate(updater, sorting);

      if (resolvedControlledState?.sorting === undefined) {
        setInternalSorting(nextSorting);
      }

      onSortingChange?.(nextSorting);
    },
    [resolvedControlledState?.sorting, onSortingChange, sorting],
  );

  const setPagination = React.useCallback(
    (updater: Updater<PaginationState>) => {
      const nextPagination = functionalUpdate(updater, pagination);

      if (resolvedControlledState?.pagination === undefined) {
        setInternalPagination(nextPagination);
      }

      onPaginationChange?.(nextPagination);
    },
    [resolvedControlledState?.pagination, onPaginationChange, pagination],
  );

  const setColumnFilters = React.useCallback(
    (updater: Updater<ColumnFiltersState>) => {
      const nextFilters = functionalUpdate(updater, columnFilters);

      if (resolvedControlledState?.columnFilters === undefined) {
        setInternalColumnFilters(nextFilters);
      }

      onFiltersChange?.(nextFilters);
    },
    [columnFilters, resolvedControlledState?.columnFilters, onFiltersChange],
  );

  const setColumnVisibility = React.useCallback(
    (updater: Updater<VisibilityState>) => {
      const nextVisibility = functionalUpdate(updater, columnVisibility);

      if (resolvedControlledState?.columnVisibility === undefined) {
        setInternalColumnVisibility(nextVisibility);
      }

      onColumnVisibilityChange?.(nextVisibility);
    },
    [
      columnVisibility,
      resolvedControlledState?.columnVisibility,
      onColumnVisibilityChange,
    ],
  );

  const setRowSelection = React.useCallback(
    (updater: Updater<RowSelectionState>) => {
      const nextSelection = functionalUpdate(updater, rowSelection);

      if (resolvedControlledState?.rowSelection === undefined) {
        setInternalRowSelection(nextSelection);
      }

      onRowSelectionChange?.(nextSelection);
    },
    [resolvedControlledState?.rowSelection, onRowSelectionChange, rowSelection],
  );

  return buildUseDataTableStateReturn(
    {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
      pagination,
    },
    {
      setSorting,
      setColumnFilters,
      setColumnVisibility,
      setRowSelection,
      setPagination,
    },
    getDefaultDataTableRowId,
    false,
  );
}

/**
 * Table state with nuqs URL sync. Only mount from a dedicated component so
 * `useDataTableUrlState` runs when (and only when) URL state is enabled.
 */
export function useDataTableStateWithUrl({
  initialState,
  state,
  onPaginationChange,
  onSortingChange,
  onFiltersChange,
  onColumnVisibilityChange,
  onRowSelectionChange,
  urlState,
  searchColumnId,
}: UseDataTableStateWithUrlOptions): UseDataTableStateReturn {
  const resolvedControlledState = state;

  const effectiveSearchColumnKey = useEffectiveSearchColumnKey(
    urlState,
    searchColumnId,
  );

  const [internalRowSelection, setInternalRowSelection] =
    React.useState<RowSelectionState>(initialState?.rowSelection ?? {});

  const urlTableState = useDataTableUrlState({
    defaultPageSize:
      urlState.defaultPageSize ?? initialState?.pagination?.pageSize ?? 10,
    pageIndexKey: urlState.pageIndexKey,
    pageSizeKey: urlState.pageSizeKey,
    sortKey: urlState.sortKey,
    filterKey: urlState.filterKey,
    searchKey: urlState.searchKey,
    visibilityKey: urlState.visibilityKey,
    debounceMs: urlState.debounceMs,
    shallow: urlState.shallow,
    scroll: urlState.scroll,
    history: urlState.history,
    clearOnDefault: urlState.clearOnDefault,
  });

  const sorting = resolvedControlledState?.sorting ?? urlTableState.sorting;

  const pagination =
    resolvedControlledState?.pagination ?? urlTableState.pagination;

  const columnVisibility =
    resolvedControlledState?.columnVisibility ?? urlTableState.columnVisibility;

  const columnFilters =
    resolvedControlledState?.columnFilters ??
    mergeSearchColumnFilter(
      urlTableState.columnFilters,
      urlTableState.globalFilter,
      effectiveSearchColumnKey,
    );

  const rowSelection =
    resolvedControlledState?.rowSelection ?? internalRowSelection;

  const setSorting = React.useCallback(
    (updater: Updater<SortingState>) => {
      const nextSorting = functionalUpdate(updater, sorting);
      urlTableState.setSorting(nextSorting);
      onSortingChange?.(nextSorting);
    },
    [onSortingChange, sorting, urlTableState],
  );

  const setPagination = React.useCallback(
    (updater: Updater<PaginationState>) => {
      const nextPagination = functionalUpdate(updater, pagination);
      urlTableState.setPagination(nextPagination);
      onPaginationChange?.(nextPagination);
    },
    [onPaginationChange, pagination, urlTableState],
  );

  const setColumnFilters = React.useCallback(
    (updater: Updater<ColumnFiltersState>) => {
      const nextFilters = functionalUpdate(updater, columnFilters);

      const { searchValue, remainingFilters } = splitSearchColumnFilter(
        nextFilters,
        effectiveSearchColumnKey,
      );

      urlTableState.setColumnFilters(remainingFilters);
      urlTableState.setGlobalFilter(searchValue);
      onFiltersChange?.(nextFilters);
    },
    [columnFilters, onFiltersChange, effectiveSearchColumnKey, urlTableState],
  );

  const setColumnVisibility = React.useCallback(
    (updater: Updater<VisibilityState>) => {
      const nextVisibility = functionalUpdate(updater, columnVisibility);
      urlTableState.setColumnVisibility(nextVisibility);
      onColumnVisibilityChange?.(nextVisibility);
    },
    [columnVisibility, onColumnVisibilityChange, urlTableState],
  );

  const setRowSelection = React.useCallback(
    (updater: Updater<RowSelectionState>) => {
      const nextSelection = functionalUpdate(updater, rowSelection);

      if (resolvedControlledState?.rowSelection === undefined) {
        setInternalRowSelection(nextSelection);
      }

      onRowSelectionChange?.(nextSelection);
    },
    [resolvedControlledState?.rowSelection, onRowSelectionChange, rowSelection],
  );

  return buildUseDataTableStateReturn(
    {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
      pagination,
    },
    {
      setSorting,
      setColumnFilters,
      setColumnVisibility,
      setRowSelection,
      setPagination,
    },
    getDefaultDataTableRowId,
    urlTableState.isPending,
  );
}
