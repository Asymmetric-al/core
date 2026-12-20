"use client";

import { Search, X } from "lucide-react";
import * as React from "react";

import { isText } from "../../../lib/guards";
import { cn } from "@asym/ui/lib/utils";

import { Button } from "../button";
import { Input } from "../input";
import { DataTableFacetedFilter } from "./data-table-faceted-filter";
import { DataTableViewOptions } from "./data-table-view-options";

import type { RowData, Table } from "./tanstack";
import type { DataTableFilterField } from "./types";

interface DataTableToolbarProps<TData extends RowData> {
  table: Table<TData>;
  filterFields?: DataTableFilterField<TData>[];
  searchKey?: string;
  searchPlaceholder?: string;
  enableColumnVisibility?: boolean;
  /** When true, search and filter controls are non-interactive (e.g. nuqs URL sync in flight). */
  urlStatePending?: boolean;
  className?: string;
  children?: React.ReactNode;
}

const EMPTY_FILTER_FIELDS: DataTableFilterField<unknown>[] = [];

export function DataTableToolbar<TData extends RowData>({
  table,
  filterFields = EMPTY_FILTER_FIELDS,
  searchKey,
  searchPlaceholder = "Search...",
  enableColumnVisibility = true,
  urlStatePending = false,
  className,
  children,
}: DataTableToolbarProps<TData>) {
  const [resetRequested, setResetRequested] = React.useState(false);
  const [resetFocused, setResetFocused] = React.useState(false);
  const urlStatePendingRef = React.useRef(urlStatePending);
  const sawUrlStatePendingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    urlStatePendingRef.current = urlStatePending;

    if (urlStatePending && resetRequested) {
      sawUrlStatePendingRef.current = true;
    }
  }, [urlStatePending, resetRequested]);
  React.useEffect((): (() => void) | undefined => {
    if (urlStatePending || !resetRequested) {
      return undefined;
    }

    if (sawUrlStatePendingRef.current) {
      sawUrlStatePendingRef.current = false;
      setResetRequested(false);

      return undefined;
    }

    // Give the parent URL transition one macrotask to publish pending.
    const timeout = window.setTimeout(() => {
      if (!urlStatePendingRef.current) {
        setResetRequested(false);
      }
    }, 1);

    return () => window.clearTimeout(timeout);
  }, [urlStatePending, resetRequested]);
  // v9 removed `table.getState()`; `table.state` is the render-read surface.
  const isFiltered = table.state.columnFilters.length > 0;

  const searchFilter =
    searchKey === undefined
      ? undefined
      : table.getColumn(searchKey)?.getFilterValue();

  return (
    <div className={cn("flex flex-col gap-4 py-4", className)}>
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
        {searchKey && (
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              value={isText(searchFilter) ? searchFilter : ""}
              onChange={(event) =>
                table.getColumn(searchKey)?.setFilterValue(event.target.value)
              }
              disabled={urlStatePending}
              aria-busy={urlStatePending || undefined}
              className="h-10 pl-10 rounded-xl bg-background border-border"
            />
          </div>
        )}
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {filterFields.map((field) => {
            const column = table.getColumn(String(field.id));

            if (!column || !field.options) {
              return null;
            }

            return (
              <DataTableFacetedFilter
                key={String(field.id)}
                column={column}
                title={field.label}
                options={field.options}
                disabled={urlStatePending}
              />
            );
          })}
          {(isFiltered || (resetRequested && resetFocused)) && (
            <Button
              aria-label="Reset filters"
              variant="ghost"
              onClick={() => {
                setResetRequested(true);
                table.resetColumnFilters();
              }}
              onFocus={() => setResetFocused(true)}
              onBlur={() => setResetFocused(false)}
              disabled={!isFiltered || urlStatePending}
              focusableWhenDisabled={resetRequested && resetFocused}
              className="h-9 px-3 rounded-xl text-muted-foreground hover:text-foreground"
            >
              Reset
              <X className="ml-2 size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {children}
          {enableColumnVisibility && (
            <DataTableViewOptions table={table} disabled={urlStatePending} />
          )}
        </div>
      </div>
    </div>
  );
}
