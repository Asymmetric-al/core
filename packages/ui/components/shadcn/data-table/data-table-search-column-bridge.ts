import { isRowFieldValue, rowFieldText } from "./row-field";

import type { ColumnFiltersState } from "./tanstack";

export interface SearchColumnSplit {
  searchValue: string;
  remainingFilters: ColumnFiltersState;
}

/**
 * Splits URL-backed global search from other column filters so `nuqs` can store
 * search in the query param (`globalFilter`) while TanStack Table uses a column id.
 */
export function splitSearchColumnFilter(
  filters: ColumnFiltersState,
  searchColumnKey?: string,
): SearchColumnSplit {
  if (!searchColumnKey) {
    return {
      searchValue: "",
      remainingFilters: filters,
    };
  }

  const remainingFilters: ColumnFiltersState = [];
  let searchValue = "";

  for (const filter of filters) {
    if (filter.id === searchColumnKey) {
      searchValue = isRowFieldValue(filter.value)
        ? rowFieldText(filter.value)
        : "";
      continue;
    }

    remainingFilters.push(filter);
  }

  return {
    searchValue,
    remainingFilters,
  };
}

/**
 * Merges URL `globalFilter` into `columnFilters` under `searchColumnKey`.
 */
export function mergeSearchColumnFilter(
  filters: ColumnFiltersState,
  globalFilter: string,
  searchColumnKey?: string,
): ColumnFiltersState {
  if (!searchColumnKey) {
    return filters;
  }

  const mergedFilters = filters.filter(
    (filter) => filter.id !== searchColumnKey,
  );

  if (globalFilter) {
    mergedFilters.unshift({
      id: searchColumnKey,
      value: globalFilter,
    });
  }

  return mergedFilters;
}
