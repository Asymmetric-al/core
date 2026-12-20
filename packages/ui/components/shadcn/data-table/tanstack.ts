/**
 * Single boundary module for TanStack Table (v9 engine).
 *
 * Every table-related import in this repo (shared UI, apps, tests) must flow
 * through this file instead of importing `@tanstack/react-table` directly, so
 * engine upgrades happen in exactly one place. Exceptions:
 * `packages/database` hooks import the engine-stable state types directly
 * (database cannot depend on `@asym/ui`), the `declare module` ColumnMeta
 * augmentation in `./types.ts` must keep targeting the real package name, and
 * table-creating files import `@tanstack/react-table-devtools` directly (it is
 * a devtools adapter, not the engine, so it stays out of this boundary).
 * Grids built on the vendored ReUI data-grid use the sibling boundary
 * `components/data-grid-panel/data-grid-engine.ts`; the vendored registry
 * files under `components/reui/data-grid` keep their upstream engine imports
 * so they can be re-synced from the registry.
 *
 * v9 registers features, row-model factories, and function registries together.
 * This module pins ONE shared feature set (`dataTableFeatures`) covering the
 * shared data-table/data-grid layer; per-table `manual*` options control which
 * processing stages run. The v8-named type aliases below are pre-bound
 * to that feature set so consumer files keep compiling with v8-era signatures
 * such as `ColumnDef<TData, TValue>` and `Table<TData>`.
 */

import {
  columnFacetingFeature,
  columnFilteringFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFacetedRowModel,
  createFacetedUniqueValues,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_arrHas,
  filterFn_arrIncludes,
  filterFn_arrIncludesAll,
  filterFn_arrIncludesSome,
  filterFn_between,
  filterFn_betweenInclusive,
  filterFn_empty,
  filterFn_endsWith,
  filterFn_equals,
  filterFn_equalsString,
  filterFn_equalsStringSensitive,
  filterFn_inDateRange,
  filterFn_inNumberRange,
  filterFn_includesString,
  filterFn_includesStringSensitive,
  filterFn_notEmpty,
  filterFn_startsWith,
  filterFn_weakEquals,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_alphanumericCaseSensitive,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  sortFn_textCaseSensitive,
  tableFeatures,
} from "@tanstack/react-table";

import type {
  Cell as TanStackCell,
  CellData,
  Column as TanStackColumn,
  ColumnDef as TanStackColumnDef,
  ColumnVisibilityState,
  Header as TanStackHeader,
  HeaderGroup as TanStackHeaderGroup,
  ReactTable,
  Row as TanStackRow,
  RowData,
  TableOptions as TanStackTableOptions,
} from "@tanstack/react-table";

const builtInFilterFns = {
  arrIncludes: filterFn_arrIncludes,
  arrIncludesAll: filterFn_arrIncludesAll,
  arrHas: filterFn_arrHas,
  arrIncludesSome: filterFn_arrIncludesSome,
  between: filterFn_between,
  betweenInclusive: filterFn_betweenInclusive,
  empty: filterFn_empty,
  endsWith: filterFn_endsWith,
  equals: filterFn_equals,
  equalsString: filterFn_equalsString,
  equalsStringSensitive: filterFn_equalsStringSensitive,
  inDateRange: filterFn_inDateRange,
  inNumberRange: filterFn_inNumberRange,
  includesString: filterFn_includesString,
  includesStringSensitive: filterFn_includesStringSensitive,
  notEmpty: filterFn_notEmpty,
  startsWith: filterFn_startsWith,
  weakEquals: filterFn_weakEquals,
};

const builtInSortFns = {
  alphanumeric: sortFn_alphanumeric,
  alphanumericCaseSensitive: sortFn_alphanumericCaseSensitive,
  basic: sortFn_basic,
  datetime: sortFn_datetime,
  text: sortFn_text,
  textCaseSensitive: sortFn_textCaseSensitive,
};

/**
 * The one explicit feature set used by every shared table instance.
 *
 * Each entry is required by current shared-layer usage:
 * - columnFacetingFeature: `column.getFacetedUniqueValues()` (faceted filter)
 * - columnFilteringFeature: toolbar search + filter chips + filtered row model
 * - columnPinningFeature: `enableColumnPinning` option, `column.getCanPin()/pin()`
 * - columnResizingFeature: `enableColumnResizing` / `columnResizeMode` options
 * - columnSizingFeature: `header.getSize()` / `column.getSize()`
 * - columnVisibilityFeature: view options menu, `row.getVisibleCells()`
 * - globalFilteringFeature: data-grid `globalFilter` search state
 * - rowPaginationFeature: pagination controls + paginated row model
 * - rowSelectionFeature: select column, action bars, selected row models
 * - rowSortingFeature: sortable column headers + sorted row model
 */
export const dataTableFeatures = tableFeatures({
  columnFacetingFeature,
  facetedRowModel: createFacetedRowModel(),
  facetedUniqueValues: createFacetedUniqueValues(),
  columnFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: builtInFilterFns,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
  rowSelectionFeature,
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: builtInSortFns,
});

export type SharedTableFeatures = typeof dataTableFeatures;

export {
  flexRender,
  functionalUpdate,
  useTable,
  tableFeatures,
} from "@tanstack/react-table";

/**
 * Structural type accepted by {@link useSelector}: any TanStack Store atom or
 * store (readonly or writable) — anything with `get()` plus a `subscribe()`
 * that returns an unsubscribe handle. `table.atoms.<slice>` and `table.store`
 * both satisfy it.
 *
 * Mirrors `useSelector`'s parameter type in `@tanstack/react-store`, which is
 * not exported from that package. `@tanstack/store`'s exported `Readable` is
 * not a substitute: it requires the observer-style `subscribe` overload,
 * which hand-built sources such as `EMPTY_TABLE_SELECTION_SOURCE` do not
 * implement.
 */
export interface TableSelectionSource<TValue> {
  get: () => TValue;
  subscribe: (listener: (value: TValue) => void) => {
    unsubscribe: () => void;
  };
}

/**
 * `useSelector` subscribes a component to an atom or store and returns the
 * (optionally selected) value — the focused-subscription primitive for table
 * chrome. The selector, when provided, should be pure; pass
 * `UseSelectorOptions.compare` to skip re-renders on compare-equal
 * selections.
 *
 * Re-exported from `@tanstack/react-store` (a direct dependency, matching
 * the store version `@tanstack/react-table` itself uses) so components keep
 * importing it from this boundary module rather than the package.
 *
 * @example
 * const pagination = useSelector(table.atoms.pagination);
 */
export { useSelector } from "@tanstack/react-store";

export type { UseSelectorOptions } from "@tanstack/react-store";

export {
  columnFacetingFeature,
  columnFilteringFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFacetedRowModel,
  createFacetedUniqueValues,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
} from "@tanstack/react-table";

/**
 * v8-name-compatible type aliases, pre-bound to `SharedTableFeatures`.
 *
 * v9 added `TFeatures` as the first generic parameter on most types and
 * constrains `TData` to `RowData` (`Record<string, any> | Array<any>`).
 * Binding the feature set here keeps consumer signatures on the v8 shape.
 */
export type Cell<
  TData extends RowData,
  TValue extends CellData = CellData,
> = TanStackCell<SharedTableFeatures, TData, TValue>;

export type Column<TData extends RowData, TValue = unknown> = TanStackColumn<
  SharedTableFeatures,
  TData,
  TValue
>;

export type ColumnDef<
  TData extends RowData,
  TValue extends CellData = CellData,
> = TanStackColumnDef<SharedTableFeatures, TData, TValue>;

export type Header<
  TData extends RowData,
  TValue extends CellData = CellData,
> = TanStackHeader<SharedTableFeatures, TData, TValue>;

export type HeaderGroup<TData extends RowData> = TanStackHeaderGroup<
  SharedTableFeatures,
  TData
>;

export type Row<TData extends RowData> = TanStackRow<
  SharedTableFeatures,
  TData
>;

/**
 * The React table instance type returned by `useTable` with the shared
 * feature set. Includes `table.state` (the default full-state selection used
 * for render reads; v8's `table.getState()` is gone in v9).
 */
export type Table<TData extends RowData> = ReactTable<
  SharedTableFeatures,
  TData
>;

export type TableOptions<TData extends RowData> = TanStackTableOptions<
  SharedTableFeatures,
  TData
>;

/** v8 name for what v9 renamed to `ColumnVisibilityState`. */
export type VisibilityState = ColumnVisibilityState;

export type {
  CellData,
  ColumnFiltersState,
  ColumnSizingState,
  ColumnVisibilityState,
  PaginationState,
  RowData,
  RowSelectionState,
  SortingState,
  TableFeatures,
  Updater,
} from "@tanstack/react-table";
