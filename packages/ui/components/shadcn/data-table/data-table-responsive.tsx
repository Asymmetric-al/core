"use client";

import * as React from "react";

import { DataTableResponsiveInner } from "./data-table-responsive-inner";
import { EMPTY_RESPONSIVE_INITIAL_STATE } from "./data-table-responsive-types";
import type { DataTableResponsiveProps } from "./data-table-responsive-types";
import {
  useDataTableStateCore,
  useDataTableStateWithUrl,
} from "./hooks/use-data-table-state";

import type { RowData } from "./tanstack";
import type { DataTableUrlStateConfig } from "./types";

type DataTableResponsiveBodyProps<TData extends RowData> = Omit<
  DataTableResponsiveProps<TData>,
  "urlState"
>;

function DataTableResponsiveBody<TData extends RowData>({
  ...props
}: DataTableResponsiveBodyProps<TData>) {
  const tableState = useDataTableStateCore({
    initialState: props.initialState,
    state: props.state,
    onSortingChange: props.onSortingChange,
    onFiltersChange: props.onFiltersChange,
    onColumnVisibilityChange: props.onColumnVisibilityChange,
    onRowSelectionChange: props.onRowSelectionChange,
    onPaginationChange: props.onPaginationChange,
  });

  return <DataTableResponsiveInner {...props} tableState={tableState} />;
}

function DataTableResponsiveWithUrl<TData extends RowData>({
  urlState,
  ...props
}: DataTableResponsiveBodyProps<TData> & {
  urlState: DataTableUrlStateConfig;
}) {
  const tableState = useDataTableStateWithUrl({
    initialState: props.initialState,
    state: props.state,
    onSortingChange: props.onSortingChange,
    onFiltersChange: props.onFiltersChange,
    onColumnVisibilityChange: props.onColumnVisibilityChange,
    onRowSelectionChange: props.onRowSelectionChange,
    onPaginationChange: props.onPaginationChange,
    searchColumnId: props.searchColumnId,
    urlState,
  });

  return <DataTableResponsiveInner {...props} tableState={tableState} />;
}

export function DataTableResponsive<TData extends RowData>({
  urlState,
  searchColumnId,
  initialState = EMPTY_RESPONSIVE_INITIAL_STATE,
  ...rest
}: DataTableResponsiveProps<TData>) {
  const urlStateConfig = React.useMemo<
    DataTableUrlStateConfig | undefined
  >(() => {
    if (urlState === undefined || urlState === false || urlState === true) {
      return urlState === true
        ? { searchColumnKey: searchColumnId }
        : undefined;
    }

    return {
      ...urlState,
      searchColumnKey: urlState.searchColumnKey ?? searchColumnId,
      defaultPageSize:
        urlState.defaultPageSize ?? initialState.pagination?.pageSize ?? 10,
    };
  }, [initialState.pagination?.pageSize, searchColumnId, urlState]);

  const shared = {
    searchColumnId,
    initialState,
    ...rest,
  };

  if (urlStateConfig) {
    return <DataTableResponsiveWithUrl {...shared} urlState={urlStateConfig} />;
  }

  return <DataTableResponsiveBody {...shared} />;
}

export type { DataTableResponsiveProps } from "./data-table-responsive-types";
