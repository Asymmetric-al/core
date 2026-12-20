"use client";

import { parseAsInteger, parseAsString, throttle, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useTransition } from "react";

import { runDetached } from "../../../../lib/detached";
import { parseColumnFiltersFromUrlString } from "../data-table-url-filter-parse";

import type {
  ColumnFiltersState,
  PaginationState,
  SortingState,
  VisibilityState,
} from "../tanstack";

export interface DataTableUrlStateOptions {
  pageIndexKey?: string;
  pageSizeKey?: string;
  sortKey?: string;
  filterKey?: string;
  searchKey?: string;
  visibilityKey?: string;
  defaultPageSize?: number;
  debounceMs?: number;
  shallow?: boolean;
  scroll?: boolean;
  history?: "push" | "replace";
  clearOnDefault?: boolean;
}

export interface DataTableUrlState {
  pagination: PaginationState;
  sorting: SortingState;
  columnFilters: ColumnFiltersState;
  columnVisibility: VisibilityState;
  globalFilter: string;
  setPagination: (pagination: PaginationState) => void;
  setSorting: (sorting: SortingState) => void;
  setColumnFilters: (filters: ColumnFiltersState) => void;
  setColumnVisibility: (visibility: VisibilityState) => void;
  setGlobalFilter: (filter: string) => void;
  resetUrlState: () => void;
  isPending: boolean;
}

function sortingToString(sorting: SortingState): string {
  if (sorting.length === 0) {
    return "";
  }

  return sorting.map((sort) => `${sort.desc ? "-" : ""}${sort.id}`).join(",");
}

function stringToSorting(str: string | null): SortingState {
  if (!str) {
    return [];
  }

  return str
    .split(",")
    .filter(Boolean)
    .map((item) => {
      const desc = item.startsWith("-");
      const id = desc ? item.slice(1) : item;

      return { id, desc };
    });
}

function filtersToString(filters: ColumnFiltersState): string {
  if (filters.length === 0) {
    return "";
  }

  return JSON.stringify(filters);
}

function visibilityToString(visibility: VisibilityState): string {
  const hidden = Object.entries(visibility).flatMap(([key, visible]) =>
    visible ? [] : [key],
  );

  return hidden.length > 0 ? hidden.join(",") : "";
}

function stringToVisibility(str: string | null): VisibilityState {
  if (!str) {
    return {};
  }

  const hidden = str.split(",").filter(Boolean);

  return Object.fromEntries(hidden.map((key) => [key, false]));
}

export function useDataTableUrlState(
  options: DataTableUrlStateOptions = {},
): DataTableUrlState {
  const pageIndexKey = options.pageIndexKey ?? "page";
  const pageSizeKey = options.pageSizeKey ?? "perPage";
  const sortKey = options.sortKey ?? "sort";
  const filterKey = options.filterKey ?? "filter";
  const searchKey = options.searchKey ?? "q";
  const visibilityKey = options.visibilityKey ?? "cols";
  const defaultPageSize = options.defaultPageSize ?? 10;
  const shallow = options.shallow ?? true;
  const scroll = options.scroll ?? false;
  const history = options.history ?? "replace";
  const clearOnDefault = options.clearOnDefault ?? true;
  const debounceMs = options.debounceMs ?? 0;

  const [isPending, startTransition] = useTransition();

  const searchParamsConfig = useMemo(
    () => ({
      pageIndex: parseAsInteger.withDefault(0),
      pageSize: parseAsInteger.withDefault(defaultPageSize),
      sort: parseAsString.withDefault(""),
      filter: parseAsString.withDefault(""),
      search: parseAsString.withDefault(""),
      visibility: parseAsString.withDefault(""),
    }),
    [defaultPageSize],
  );

  const urlKeys = useMemo(
    () => ({
      pageIndex: pageIndexKey,
      pageSize: pageSizeKey,
      sort: sortKey,
      filter: filterKey,
      search: searchKey,
      visibility: visibilityKey,
    }),
    [pageIndexKey, pageSizeKey, sortKey, filterKey, searchKey, visibilityKey],
  );

  const [searchParams, setSearchParams] = useQueryStates(searchParamsConfig, {
    shallow,
    scroll,
    history,
    clearOnDefault,
    limitUrlUpdates: throttle(debounceMs),
    urlKeys,
  });

  const pagination = useMemo<PaginationState>(
    () => ({
      pageIndex: searchParams.pageIndex,
      pageSize: searchParams.pageSize,
    }),
    [searchParams.pageIndex, searchParams.pageSize],
  );

  const sorting = useMemo<SortingState>(
    () => stringToSorting(searchParams.sort),
    [searchParams.sort],
  );

  const rawFilterParam = searchParams.filter;

  const filterParse = useMemo(
    () => parseColumnFiltersFromUrlString(rawFilterParam),
    [rawFilterParam],
  );

  const columnFilters = filterParse.filters;

  const shouldClearFilterParam =
    !filterParse.ok && filterParse.shouldClearParam;

  useEffect(() => {
    if (!shouldClearFilterParam) {
      return;
    }

    startTransition(() => {
      runDetached(setSearchParams({ filter: null }));
    });
  }, [shouldClearFilterParam, setSearchParams]);

  const columnVisibility = useMemo<VisibilityState>(
    () => stringToVisibility(searchParams.visibility),
    [searchParams.visibility],
  );

  const globalFilter = searchParams.search;

  const setPagination = useCallback(
    (newPagination: PaginationState) => {
      startTransition(() => {
        runDetached(
          setSearchParams({
            pageIndex:
              newPagination.pageIndex === 0 ? null : newPagination.pageIndex,
            pageSize:
              newPagination.pageSize === defaultPageSize
                ? null
                : newPagination.pageSize,
          }),
        );
      });
    },
    [setSearchParams, defaultPageSize],
  );

  const setSorting = useCallback(
    (newSorting: SortingState) => {
      startTransition(() => {
        const sortStr = sortingToString(newSorting);
        runDetached(
          setSearchParams({
            sort: sortStr || null,
            pageIndex: null,
          }),
        );
      });
    },
    [setSearchParams],
  );

  const setColumnFilters = useCallback(
    (newFilters: ColumnFiltersState) => {
      startTransition(() => {
        const filterStr = filtersToString(newFilters);
        runDetached(
          setSearchParams({
            filter: filterStr || null,
            pageIndex: null,
          }),
        );
      });
    },
    [setSearchParams],
  );

  const setColumnVisibility = useCallback(
    (newVisibility: VisibilityState) => {
      startTransition(() => {
        const visStr = visibilityToString(newVisibility);
        runDetached(
          setSearchParams({
            visibility: visStr || null,
          }),
        );
      });
    },
    [setSearchParams],
  );

  const setGlobalFilter = useCallback(
    (filter: string) => {
      startTransition(() => {
        runDetached(
          setSearchParams({
            search: filter || null,
            pageIndex: null,
          }),
        );
      });
    },
    [setSearchParams],
  );

  const resetUrlState = useCallback(() => {
    startTransition(() => {
      runDetached(setSearchParams(null));
    });
  }, [setSearchParams]);

  return {
    pagination,
    sorting,
    columnFilters,
    columnVisibility,
    globalFilter,
    setPagination,
    setSorting,
    setColumnFilters,
    setColumnVisibility,
    setGlobalFilter,
    resetUrlState,
    isPending,
  };
}

export function createDataTableSearchParams(
  options: DataTableUrlStateOptions = {},
) {
  const pageIndexKey = options.pageIndexKey ?? "page";
  const pageSizeKey = options.pageSizeKey ?? "perPage";
  const sortKey = options.sortKey ?? "sort";
  const filterKey = options.filterKey ?? "filter";
  const searchKey = options.searchKey ?? "q";
  const visibilityKey = options.visibilityKey ?? "cols";
  const defaultPageSize = options.defaultPageSize ?? 10;

  return {
    [pageIndexKey]: parseAsInteger.withDefault(0),
    [pageSizeKey]: parseAsInteger.withDefault(defaultPageSize),
    [sortKey]: parseAsString.withDefault(""),
    [filterKey]: parseAsString.withDefault(""),
    [searchKey]: parseAsString.withDefault(""),
    [visibilityKey]: parseAsString.withDefault(""),
  };
}
