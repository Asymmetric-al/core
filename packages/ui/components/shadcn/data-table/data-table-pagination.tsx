"use client";

import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { Button } from "../button";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../select";
import {
  areChromeTablePropsInterchangeable,
  EMPTY_TABLE_SELECTION_SOURCE,
  getTableSliceAtoms,
  useStableChromeProps,
} from "./data-table-chrome-memo";
import { useSelector } from "./tanstack";
import { DEFAULT_PAGE_SIZES } from "./types";

import type {
  ColumnFiltersState,
  PaginationState,
  RowData,
  RowSelectionState,
  Table,
  TableSelectionSource,
} from "./tanstack";

interface DataTablePaginationProps<TData extends RowData> {
  table: Table<TData>;
  pageSizes?: readonly number[];
  showSelectedCount?: boolean;
  className?: string;
  /** When true, pagination controls are disabled during URL query transitions (nuqs). */
  urlStatePending?: boolean;
}

function PaginationPageSize<TData extends RowData>({
  availablePageSizes,
  pagination,
  table,
  urlStatePending,
}: {
  availablePageSizes: readonly number[];
  pagination: PaginationState;
  table: Table<TData>;
  urlStatePending: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <Select
        items={availablePageSizes.map((pageSize) => ({
          value: `${pageSize}`,
          label: pageSize,
        }))}
        value={`${pagination.pageSize}`}
        onValueChange={(value) => {
          if (value === null) {
            return;
          }

          const nextPageSize = Number(value);

          if (Number.isInteger(nextPageSize) && nextPageSize > 0) {
            table.setPageSize(nextPageSize);
          }
        }}
        disabled={urlStatePending}
      >
        <SelectControlLabel className="text-sm font-medium whitespace-nowrap">
          Rows per page
        </SelectControlLabel>
        <SelectTrigger className="h-9 w-18 rounded-xl">
          <SelectValue placeholder={pagination.pageSize} />
        </SelectTrigger>
        <SelectContent side="top" className="rounded-xl">
          {availablePageSizes.map((pageSize) => (
            <SelectItem
              key={pageSize}
              value={`${pageSize}`}
              className="rounded-lg"
            >
              {pageSize}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function PaginationPageCount<TData extends RowData>({
  pagination,
  table,
}: {
  pagination: PaginationState;
  table: Table<TData>;
}) {
  const pageCount = table.getPageCount();

  return (
    <div className="flex items-center justify-center text-sm font-medium whitespace-nowrap">
      {pageCount < 0
        ? `Page ${pagination.pageIndex + 1}`
        : `Page ${pagination.pageIndex + 1} of ${pageCount || 1}`}
    </div>
  );
}

function PaginationNavigation<TData extends RowData>({
  setPendingAction,
  table,
  setFocusedAction,
  urlStatePending,
  pendingAction,
  focusedAction,
}: {
  setPendingAction: React.Dispatch<
    React.SetStateAction<"first" | "previous" | "next" | "last" | null>
  >;
  table: Table<TData>;
  setFocusedAction: React.Dispatch<
    React.SetStateAction<"first" | "previous" | "next" | "last" | null>
  >;
  urlStatePending: boolean;
  pendingAction: "first" | "previous" | "next" | "last" | null;
  focusedAction: "first" | "previous" | "next" | "last" | null;
}) {
  return (
    <div className="flex items-center gap-2 pointer-coarse:*:min-w-11">
      <Button
        aria-label="Go to first page"
        variant="outline"
        className="hidden size-9 p-0 lg:flex rounded-xl"
        onClick={() => {
          setPendingAction("first");
          table.setPageIndex(0);
        }}
        onFocus={() => setFocusedAction("first")}
        onBlur={() => setFocusedAction(null)}
        disabled={urlStatePending || !table.getCanPreviousPage()}
        focusableWhenDisabled={
          pendingAction === "first" && focusedAction === "first"
        }
      >
        <ChevronsLeft className="size-4" aria-hidden="true" />
      </Button>
      <Button
        aria-label="Go to previous page"
        variant="outline"
        className="size-9 p-0 rounded-xl"
        onClick={() => {
          setPendingAction("previous");
          table.previousPage();
        }}
        onFocus={() => setFocusedAction("previous")}
        onBlur={() => setFocusedAction(null)}
        disabled={urlStatePending || !table.getCanPreviousPage()}
        focusableWhenDisabled={
          pendingAction === "previous" && focusedAction === "previous"
        }
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
      </Button>
      <Button
        aria-label="Go to next page"
        variant="outline"
        className="size-9 p-0 rounded-xl"
        onClick={() => {
          setPendingAction("next");
          table.nextPage();
        }}
        onFocus={() => setFocusedAction("next")}
        onBlur={() => setFocusedAction(null)}
        disabled={urlStatePending || !table.getCanNextPage()}
        focusableWhenDisabled={
          pendingAction === "next" && focusedAction === "next"
        }
      >
        <ChevronRight className="size-4" aria-hidden="true" />
      </Button>
      <Button
        aria-label="Go to last page"
        variant="outline"
        className="hidden size-9 p-0 lg:flex rounded-xl"
        onClick={() => {
          setPendingAction("last");
          table.setPageIndex(table.getPageCount() - 1);
        }}
        onFocus={() => setFocusedAction("last")}
        onBlur={() => setFocusedAction(null)}
        disabled={
          urlStatePending || table.getPageCount() < 0 || !table.getCanNextPage()
        }
        focusableWhenDisabled={
          pendingAction === "last" && focusedAction === "last"
        }
      >
        <ChevronsRight className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

function DataTablePaginationImpl<TData extends RowData>({
  table,
  pageSizes = DEFAULT_PAGE_SIZES,
  showSelectedCount = true,
  className,
  urlStatePending = false,
}: DataTablePaginationProps<TData>) {
  const [pendingAction, setPendingAction] = React.useState<
    "first" | "previous" | "next" | "last" | null
  >(null);

  const [focusedAction, setFocusedAction] = React.useState<
    "first" | "previous" | "next" | "last" | null
  >(null);

  const urlStatePendingRef = React.useRef(urlStatePending);
  const sawUrlStatePendingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    urlStatePendingRef.current = urlStatePending;

    if (urlStatePending && pendingAction !== null) {
      sawUrlStatePendingRef.current = true;
    }
  }, [urlStatePending, pendingAction]);
  // URL setters start their transition in the click. A local/no-op action
  // must not claim a later, unrelated transition.
  React.useEffect((): (() => void) | undefined => {
    if (urlStatePending || pendingAction === null) {
      return undefined;
    }

    if (sawUrlStatePendingRef.current) {
      sawUrlStatePendingRef.current = false;
      setPendingAction(null);

      return undefined;
    }

    // Give the parent URL transition one macrotask to publish pending.
    const timeout = window.setTimeout(() => {
      if (!urlStatePendingRef.current) {
        setPendingAction(null);
      }
    }, 1);

    return () => window.clearTimeout(timeout);
  }, [urlStatePending, pendingAction]);
  // Focused subscriptions: the memo comparator below stops this component
  // from re-rendering with its table-owning parent, so every state slice it
  // renders needs its own subscription. Do not read `table.state` here — the
  // memoized `table` prop can be an older wrapper whose `.state` snapshot is
  // stale; the slice atoms are always live.
  const atoms = getTableSliceAtoms(table);

  const paginationSource: TableSelectionSource<PaginationState | undefined> =
    atoms?.pagination ?? EMPTY_TABLE_SELECTION_SOURCE;

  const subscribedPagination = useSelector(paginationSource);

  // The selected-row count is the only row-selection read; skip that
  // subscription entirely when the count is not rendered.
  const rowSelectionSource: TableSelectionSource<
    RowSelectionState | undefined
  > =
    showSelectedCount && atoms !== undefined
      ? atoms.rowSelection
      : EMPTY_TABLE_SELECTION_SOURCE;

  useSelector(rowSelectionSource);

  // The filtered row count and page count are derived through the filtered
  // row model, so filter-state changes must re-render this chrome too. Data
  // changes are covered by the memo comparator (`options.data` identity).
  const columnFiltersSource: TableSelectionSource<
    ColumnFiltersState | undefined
  > = atoms?.columnFilters ?? EMPTY_TABLE_SELECTION_SOURCE;

  useSelector(columnFiltersSource);

  const globalFilterSource: TableSelectionSource<unknown> =
    atoms?.globalFilter ?? EMPTY_TABLE_SELECTION_SOURCE;

  useSelector(globalFilterSource);

  // Minimal table doubles in tests have no slice atoms; fall back to the
  // wrapper snapshot, which is current for a non-memoized double.
  const pagination = subscribedPagination ?? table.state.pagination;

  const availablePageSizes =
    pageSizes.includes(pagination.pageSize) ||
    !Number.isInteger(pagination.pageSize) ||
    pagination.pageSize <= 0
      ? pageSizes
      : [pagination.pageSize, ...pageSizes];

  const pageCount = table.getPageCount();
  const rowCount = table.getRowCount();

  const selectedCount = showSelectedCount
    ? table.getFilteredSelectedRowModel().rows.length
    : 0;

  const filteredCount = showSelectedCount
    ? table.getFilteredRowModel().rows.length
    : 0;

  const showsPageNavigation =
    pageCount > 1 || pageCount === -1 || pagination.pageIndex > 0;

  const showsPageSize =
    showsPageNavigation || rowCount > Math.min(...availablePageSizes);

  const showsSelectedCount =
    showSelectedCount && (filteredCount > 0 || selectedCount > 0);

  if (!(showsPageSize || showsSelectedCount)) {
    return null;
  }

  return (
    <div
      className={cn(
        "@container/pagination flex min-w-0 flex-wrap items-center justify-center gap-4 py-4",
        className,
      )}
      aria-busy={urlStatePending || undefined}
    >
      {showsSelectedCount && (
        <div className="text-sm text-muted-foreground @3xl/pagination:mr-auto">
          {selectedCount} of {filteredCount}{" "}
          {filteredCount === 1 ? "row" : "rows"} selected
        </div>
      )}
      {showsPageSize && (
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-4 @xl/pagination:gap-6 @3xl/pagination:ml-auto @3xl/pagination:gap-8">
          <PaginationPageSize
            availablePageSizes={availablePageSizes}
            pagination={pagination}
            table={table}
            urlStatePending={urlStatePending}
          />
          {showsPageNavigation && (
            <>
              <PaginationPageCount pagination={pagination} table={table} />
              <PaginationNavigation
                setPendingAction={setPendingAction}
                table={table}
                setFocusedAction={setFocusedAction}
                urlStatePending={urlStatePending}
                pendingAction={pendingAction}
                focusedAction={focusedAction}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function arePaginationPropsEqual<TData extends RowData>(
  previous: DataTablePaginationProps<TData>,
  next: DataTablePaginationProps<TData>,
): boolean {
  return (
    areChromeTablePropsInterchangeable(previous.table, next.table) &&
    previous.pageSizes === next.pageSizes &&
    previous.showSelectedCount === next.showSelectedCount &&
    previous.className === next.className &&
    previous.urlStatePending === next.urlStatePending
  );
}

/**
 * Memoized with a table-aware comparator: v9's `useTable` returns a fresh
 * wrapper object on every parent render, so a plain identity compare of the
 * `table` prop would defeat `React.memo`. Combined with the focused slice
 * subscriptions above, this chrome stops re-rendering on unrelated table
 * state changes (e.g. sorting or column visibility).
 *
 * The rendered element is kept while the comparator holds, so the generic
 * props stay typed end to end.
 */
export function DataTablePagination<TData extends RowData>(
  props: DataTablePaginationProps<TData>,
) {
  const stable = useStableChromeProps(props, arePaginationPropsEqual);

  return React.useMemo(() => <DataTablePaginationImpl {...stable} />, [stable]);
}
