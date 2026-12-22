"use client";

// Sanctioned boundary exception (see ./tanstack.ts): devtools adapter only.
import { useTanStackTableDevtools } from "@tanstack/react-table-devtools";
import { Inbox } from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { dataTableFeatures, flexRender, useTable } from "./tanstack";
import type {
  ColumnDef,
  ColumnFiltersState,
  SortingState,
  VisibilityState,
  RowData,
  RowSelectionState,
  PaginationState,
  Row,
  Table as DataTableInstance,
  TableOptions,
} from "./tanstack";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../table";
import { Checkbox } from "../checkbox";
import { DataTableActionBar } from "./data-table-action-bar";
import { dataTableEmptyMessage } from "./data-table-empty-message";
import { DataTablePagination } from "./data-table-pagination";
import { DataTableRowActions } from "./data-table-row-actions";
import {
  DataTableSkeleton,
  DataTableLoadingOverlay,
} from "./data-table-skeleton";
import { EMPTY_RESPONSIVE_FILTER_FIELDS } from "./data-table-responsive-types";
import { DataTableToolbar } from "./data-table-toolbar";
import {
  useDataTableStateCore,
  useDataTableStateWithUrl,
} from "./hooks/use-data-table-state";
import { useDataTableVirtualization } from "./hooks/use-data-table-virtualization";

import type { UseDataTableStateReturn } from "./hooks/use-data-table-state";
import type {
  DataTableControlledState,
  DataTableFilterField,
  DataTableConfig,
  DataTableInteractiveRowAction,
  DataTableUrlStateConfig,
} from "./types";

interface PageRowSelection {
  getIsAllPageRowsSelected: () => boolean;
  getIsSomePageRowsSelected: () => boolean;
  toggleAllPageRowsSelected: (value?: boolean) => void;
}

interface RowSelection {
  getIsSelected: () => boolean;
  toggleSelected: (value?: boolean) => void;
}

interface EligibleRowSelection extends RowSelection {
  getCanSelect: () => boolean;
}

function SelectAllPageRowsHeader({ table }: { table: PageRowSelection }) {
  return (
    <Checkbox
      checked={table.getIsAllPageRowsSelected()}
      indeterminate={
        table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()
      }
      onCheckedChange={(value) => {
        table.toggleAllPageRowsSelected(value);
      }}
      aria-label="Select all"
      className="translate-y-0.5"
    />
  );
}

function SelectEligibleRowCell({ row }: { row: EligibleRowSelection }) {
  return (
    <Checkbox
      checked={row.getIsSelected()}
      onCheckedChange={(value) => {
        row.toggleSelected(value);
      }}
      aria-label="Select row"
      className="translate-y-0.5"
      disabled={!row.getCanSelect()}
      onClick={(event) => {
        event.stopPropagation();
      }}
    />
  );
}

const EMPTY_DATA_TABLE_CONFIG: DataTableConfig = {};

export interface DataTableBodyWithTableStateProps<TData extends RowData> {
  columns: ColumnDef<TData>[];
  data: TData[];
  filterFields: DataTableFilterField<TData>[];
  toolbarSearchColumnId?: string;
  searchPlaceholder?: string;
  config?: DataTableConfig;
  isLoading: boolean;
  pageCount?: number;
  rowCount?: number;
  actionBarActions?: {
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
    onClick: (rows: TData[]) => void;
    variant?: "default" | "destructive";
  }[];
  rowActions?: DataTableInteractiveRowAction<TData>[];
  getRowActionAriaLabel?: (row: Row<TData>) => string;
  onRowClick?: (row: Row<TData>) => void;
  getRowId?: TableOptions<TData>["getRowId"];
  className?: string;
  tableClassName?: string;
  emptyState?: React.ReactNode;
  toolbar?: React.ReactNode;
  tableState: UseDataTableStateReturn;
  /**
   * Unique TanStack Table devtools `key`. When set, the table registers with
   * TanStack Devtools (development builds only; the adapter no-ops in
   * production).
   */
  devtoolsKey?: string;
}

const EMPTY_DATA_TABLE_INITIAL_STATE: Record<string, never> = {};

export type DataTableBodyShellProps<TData extends RowData> = {
  columns: ColumnDef<TData>[];
  data: TData[];
  filterFields?: DataTableFilterField<TData>[];
  searchColumnId?: string;
  searchPlaceholder?: string;
  config?: DataTableConfig;
  isLoading?: boolean;
  pageCount?: number;
  rowCount?: number;
  onPaginationChange?: (pagination: PaginationState) => void;
  onSortingChange?: (sorting: SortingState) => void;
  onFiltersChange?: (filters: ColumnFiltersState) => void;
  onRowSelectionChange?: (selection: RowSelectionState) => void;
  onColumnVisibilityChange?: (visibility: VisibilityState) => void;
  actionBarActions?: {
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
    onClick: (rows: TData[]) => void;
    variant?: "default" | "destructive";
  }[];
  rowActions?: DataTableInteractiveRowAction<TData>[];
  getRowActionAriaLabel?: (row: Row<TData>) => string;
  onRowClick?: (row: Row<TData>) => void;
  state?: DataTableControlledState;
  getRowId?: TableOptions<TData>["getRowId"];
  className?: string;
  tableClassName?: string;
  emptyState?: React.ReactNode;
  toolbar?: React.ReactNode;
  initialState?: {
    pagination?: PaginationState;
    sorting?: SortingState;
    columnFilters?: ColumnFiltersState;
    columnVisibility?: VisibilityState;
    rowSelection?: RowSelectionState;
  };
  /**
   * Unique TanStack Table devtools `key`. When set, the table registers with
   * TanStack Devtools (development builds only; the adapter no-ops in
   * production).
   */
  devtoolsKey?: string;
};

function DataTableBodyToolbar<TData extends RowData>({
  enableFilters,
  toolbar,
  table,
  filterFields,
  toolbarSearchColumnId,
  searchPlaceholder,
  enableColumnVisibility,
  urlStatePending,
}: {
  enableFilters: boolean;
  toolbar?: React.ReactNode;
  table: DataTableInstance<TData>;
  filterFields: DataTableFilterField<TData>[];
  toolbarSearchColumnId?: string;
  searchPlaceholder?: string;
  enableColumnVisibility: boolean;
  urlStatePending?: boolean;
}) {
  if (!enableFilters) {
    return null;
  }

  return (
    toolbar ?? (
      <DataTableToolbar
        table={table}
        filterFields={filterFields}
        searchKey={toolbarSearchColumnId}
        searchPlaceholder={searchPlaceholder}
        enableColumnVisibility={enableColumnVisibility}
        urlStatePending={urlStatePending}
      />
    )
  );
}

function DataTableBodyTableFrame<TData extends RowData>({
  table,
  tableColumns,
  tableContainerRef,
  isVirtualized,
  containerHeight,
  virtualRows,
  virtualPaddingTop,
  virtualPaddingBottom,
  rows,
  renderRow,
  rowActionsColumnCount,
  emptyState,
  tableClassName,
  isLoading,
}: {
  table: DataTableInstance<TData>;
  tableColumns: ColumnDef<TData>[];
  tableContainerRef: React.RefObject<HTMLDivElement | null>;
  isVirtualized: boolean;
  containerHeight?: number | string;
  virtualRows: { index: number }[];
  virtualPaddingTop: number;
  virtualPaddingBottom: number;
  rows: Row<TData>[];
  renderRow: (row: Row<TData>) => React.ReactNode;
  rowActionsColumnCount: number;
  emptyState: React.ReactNode;
  tableClassName?: string;
  isLoading: boolean;
}) {
  const populatedRows = isVirtualized ? (
    <>
      {virtualPaddingTop > 0 && (
        <TableRow>
          <TableCell
            colSpan={tableColumns.length + rowActionsColumnCount}
            className="p-0"
            style={{ height: virtualPaddingTop }}
          />
        </TableRow>
      )}
      {virtualRows.map((virtualRow) => {
        const row = rows[virtualRow.index];

        return row === undefined ? null : renderRow(row);
      })}
      {virtualPaddingBottom > 0 && (
        <TableRow>
          <TableCell
            colSpan={tableColumns.length + rowActionsColumnCount}
            className="p-0"
            style={{ height: virtualPaddingBottom }}
          />
        </TableRow>
      )}
    </>
  ) : (
    rows.map((row) => renderRow(row))
  );

  return (
    <div className="relative">
      <DataTableLoadingOverlay isLoading={isLoading} />
      <div
        className={cn(
          "rounded-2xl border border-border bg-card overflow-hidden shadow-sm",
          tableClassName,
        )}
      >
        <div
          ref={tableContainerRef}
          className={cn(isVirtualized && "overflow-y-auto")}
          style={isVirtualized ? { maxHeight: containerHeight } : undefined}
        >
          <Table>
            <TableHeader className="bg-muted/30">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow
                  key={headerGroup.id}
                  className="hover:bg-transparent border-border"
                >
                  {headerGroup.headers.map((header) => {
                    const meta = header.column.columnDef.meta;

                    return (
                      <TableHead
                        key={header.id}
                        className={cn(
                          "h-12 px-4 text-xs font-semibold text-muted-foreground",
                          meta?.headerClassName,
                        )}
                        style={{
                          width:
                            header.getSize() === 150
                              ? undefined
                              : header.getSize(),
                        }}
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                      </TableHead>
                    );
                  })}
                  {rowActionsColumnCount > 0 && (
                    <TableHead className="h-12 px-4 text-right text-xs font-semibold text-muted-foreground">
                      Actions
                    </TableHead>
                  )}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.length > 0 ? (
                populatedRows
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={tableColumns.length + rowActionsColumnCount}
                    className="h-64"
                  >
                    {emptyState}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

function DataTableBodyEmptyState({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-atomic="true"
      className="flex flex-col items-center justify-center py-12 text-center"
    >
      <div className="rounded-2xl bg-muted/50 p-4 mb-4">
        <Inbox className="size-10 text-muted-foreground" />
      </div>
      <h3 className="text-lg font-semibold">{message}</h3>
    </div>
  );
}

function DataTableBodyFooter<TData extends RowData>({
  enablePagination,
  enableRowSelection,
  table,
  actionBarActions,
  urlStatePending,
}: {
  enablePagination: boolean;
  enableRowSelection: boolean;
  table: DataTableInstance<TData>;
  actionBarActions?: DataTableBodyWithTableStateProps<TData>["actionBarActions"];
  urlStatePending?: boolean;
}) {
  return (
    <>
      {enablePagination && (
        <DataTablePagination
          table={table}
          showSelectedCount={enableRowSelection}
          urlStatePending={urlStatePending}
        />
      )}
      {enableRowSelection && (
        <DataTableActionBar table={table} actions={actionBarActions} />
      )}
    </>
  );
}

export function DataTableBodyWithTableState<TData extends RowData>({
  columns,
  data,
  filterFields,
  toolbarSearchColumnId,
  searchPlaceholder,
  config = EMPTY_DATA_TABLE_CONFIG,
  isLoading,
  pageCount,
  rowCount,
  actionBarActions,
  rowActions,
  getRowActionAriaLabel,
  onRowClick,
  getRowId,
  className,
  tableClassName,
  emptyState,
  toolbar,
  tableState,
  devtoolsKey,
}: DataTableBodyWithTableStateProps<TData>) {
  const {
    enableRowSelection = true,
    enableColumnVisibility = true,
    enablePagination = true,
    enableFilters = true,
    enableSorting = true,
    enableMultiSort = true,
    enableColumnPinning = false,
    manualPagination = false,
    manualSorting = false,
    manualFiltering = false,
  } = config;

  const selectColumn = React.useMemo<ColumnDef<TData>>(
    () => ({
      id: "select",
      header: SelectAllPageRowsHeader,
      cell: SelectEligibleRowCell,
      enableSorting: false,
      enableHiding: false,
      size: 40,
    }),
    [],
  );

  const tableColumns = React.useMemo<ColumnDef<TData>[]>(() => {
    if (enableRowSelection) {
      return [selectColumn, ...columns];
    }

    return columns;
  }, [columns, enableRowSelection, selectColumn]);

  const resolvedRowCount = rowCount ?? undefined;

  const resolvedPageCount =
    rowCount === undefined ? (pageCount ?? undefined) : undefined;

  React.useEffect(() => {
    if (
      process.env.NODE_ENV !== "production" &&
      rowCount !== undefined &&
      pageCount !== undefined
    ) {
      console.warn(
        "[asym/ui] DataTable received both rowCount and pageCount. pageCount is ignored because rowCount is authoritative. Pass only one of these props.",
      );
    }
  }, [pageCount, rowCount]);

  const table = useTable({
    features: dataTableFeatures,
    // Shared feature slots provide the row models; manual flags skip each stage.
    data,
    columns: tableColumns,
    // Devtools identity: registration is skipped unless a key exists.
    key: devtoolsKey,
    rowCount: resolvedRowCount,
    pageCount: resolvedPageCount,
    getRowId: getRowId ?? tableState.getRowId,
    state: tableState.state,
    enableRowSelection,
    enableSorting,
    enableMultiSort,
    enableColumnPinning,
    manualPagination,
    manualSorting,
    manualFiltering,
    onRowSelectionChange: tableState.handlers.onRowSelectionChange,
    onSortingChange: tableState.handlers.onSortingChange,
    onColumnFiltersChange: tableState.handlers.onColumnFiltersChange,
    onColumnVisibilityChange: tableState.handlers.onColumnVisibilityChange,
    onPaginationChange: tableState.handlers.onPaginationChange,
  });

  // Called unconditionally (hooks rules); `enabled` gates the registration,
  // and the adapter exports a no-op outside development builds.
  useTanStackTableDevtools(table, { enabled: Boolean(devtoolsKey) });

  const tableContainerRef = React.useRef<HTMLDivElement>(null);
  const rows = table.getRowModel().rows;

  const getVirtualRowKey = React.useCallback(
    (index: number) => rows[index]?.id ?? index,
    [rows],
  );

  const virtualizationConfig = React.useMemo(
    () => ({
      ...config.virtualization,
      getItemKey: config.virtualization?.getItemKey ?? getVirtualRowKey,
    }),
    [config.virtualization, getVirtualRowKey],
  );

  const {
    config: resolvedVirtualization,
    virtualItems: virtualRows,
    paddingTop: virtualPaddingTop,
    paddingBottom: virtualPaddingBottom,
    isEnabled: isVirtualized,
  } = useDataTableVirtualization({
    count: rows.length,
    scrollElementRef: tableContainerRef,
    virtualization: virtualizationConfig,
    legacy: {
      enabled: config.enableVirtualization,
      estimateSize: config.virtualRowHeight,
      overscan: config.virtualOverscan,
      containerHeight: config.virtualContainerHeight,
    },
    defaults: {
      enabled: false,
      estimateSize: 56,
      overscan: 8,
      containerHeight: 640,
    },
  });

  const rowActionsColumnCount =
    rowActions !== undefined && rowActions.length > 0 ? 1 : 0;

  const renderRowActionsCell = (row: Row<TData>) => {
    if (rowActions === undefined || rowActions.length === 0) {
      return null;
    }

    return (
      <TableCell className="w-0 p-4 text-right">
        <DataTableRowActions
          row={row}
          actions={rowActions}
          getAriaLabel={getRowActionAriaLabel}
        />
      </TableCell>
    );
  };

  const renderRow = (row: Row<TData>) => (
    <TableRow
      key={row.id}
      data-state={row.getIsSelected() && "selected"}
      className={cn(
        "hover:bg-muted/30 transition-colors border-border data-[state=selected]:bg-muted/50",
        onRowClick && "cursor-pointer",
      )}
      tabIndex={onRowClick ? 0 : undefined}
      onClick={() => onRowClick?.(row)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }

        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onRowClick?.(row);
        }
      }}
    >
      {row.getVisibleCells().map((cell) => {
        const meta = cell.column.columnDef.meta;

        return (
          <TableCell key={cell.id} className={cn("p-4", meta?.cellClassName)}>
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </TableCell>
        );
      })}
      {renderRowActionsCell(row)}
    </TableRow>
  );

  if (isLoading && data.length === 0) {
    return <DataTableSkeleton columnCount={columns.length} />;
  }

  return (
    <div className={cn("w-full space-y-4", className)}>
      <DataTableBodyToolbar
        enableFilters={enableFilters}
        toolbar={toolbar}
        table={table}
        filterFields={filterFields}
        toolbarSearchColumnId={toolbarSearchColumnId}
        searchPlaceholder={searchPlaceholder}
        enableColumnVisibility={enableColumnVisibility}
        urlStatePending={tableState.isUrlStatePending}
      />
      <DataTableBodyTableFrame
        table={table}
        tableColumns={tableColumns}
        tableContainerRef={tableContainerRef}
        isVirtualized={isVirtualized}
        containerHeight={resolvedVirtualization.containerHeight}
        virtualRows={virtualRows}
        virtualPaddingTop={virtualPaddingTop}
        virtualPaddingBottom={virtualPaddingBottom}
        rows={rows}
        renderRow={renderRow}
        rowActionsColumnCount={rowActionsColumnCount}
        emptyState={
          emptyState ?? (
            <DataTableBodyEmptyState
              message={dataTableEmptyMessage(table, toolbarSearchColumnId)}
            />
          )
        }
        tableClassName={tableClassName}
        isLoading={isLoading}
      />
      <DataTableBodyFooter
        enablePagination={enablePagination}
        enableRowSelection={enableRowSelection}
        table={table}
        actionBarActions={actionBarActions}
        urlStatePending={tableState.isUrlStatePending}
      />
    </div>
  );
}

export function DataTableBody<TData extends RowData>({
  columns,
  data,
  filterFields = EMPTY_RESPONSIVE_FILTER_FIELDS,
  searchColumnId,
  searchPlaceholder,
  config,
  isLoading = false,
  pageCount,
  rowCount,
  onPaginationChange,
  onSortingChange,
  onFiltersChange,
  onRowSelectionChange,
  onColumnVisibilityChange,
  actionBarActions,
  rowActions,
  getRowActionAriaLabel,
  onRowClick,
  state,
  getRowId,
  className,
  tableClassName,
  emptyState,
  toolbar,
  initialState = EMPTY_DATA_TABLE_INITIAL_STATE,
  devtoolsKey,
}: DataTableBodyShellProps<TData>) {
  const tableState = useDataTableStateCore({
    initialState,
    state,
    onSortingChange,
    onFiltersChange,
    onPaginationChange,
    onRowSelectionChange,
    onColumnVisibilityChange,
  });

  return (
    <DataTableBodyWithTableState
      columns={columns}
      data={data}
      filterFields={filterFields}
      toolbarSearchColumnId={searchColumnId}
      searchPlaceholder={searchPlaceholder}
      config={config}
      isLoading={isLoading}
      pageCount={pageCount}
      rowCount={rowCount}
      actionBarActions={actionBarActions}
      rowActions={rowActions}
      getRowActionAriaLabel={getRowActionAriaLabel}
      onRowClick={onRowClick}
      getRowId={getRowId}
      className={className}
      tableClassName={tableClassName}
      emptyState={emptyState}
      toolbar={toolbar}
      tableState={tableState}
      devtoolsKey={devtoolsKey}
    />
  );
}

export function DataTableBodyWithUrl<TData extends RowData>({
  columns,
  data,
  filterFields = EMPTY_RESPONSIVE_FILTER_FIELDS,
  searchColumnId,
  searchPlaceholder,
  config,
  isLoading = false,
  pageCount,
  rowCount,
  onPaginationChange,
  onSortingChange,
  onFiltersChange,
  onRowSelectionChange,
  onColumnVisibilityChange,
  actionBarActions,
  rowActions,
  getRowActionAriaLabel,
  onRowClick,
  state,
  getRowId,
  className,
  tableClassName,
  emptyState,
  toolbar,
  initialState = EMPTY_DATA_TABLE_INITIAL_STATE,
  devtoolsKey,
  urlState,
}: DataTableBodyShellProps<TData> & {
  urlState: DataTableUrlStateConfig;
}) {
  const tableState = useDataTableStateWithUrl({
    initialState,
    state,
    onSortingChange,
    onFiltersChange,
    onPaginationChange,
    onRowSelectionChange,
    onColumnVisibilityChange,
    searchColumnId,
    urlState,
  });

  return (
    <DataTableBodyWithTableState
      columns={columns}
      data={data}
      filterFields={filterFields}
      toolbarSearchColumnId={searchColumnId}
      searchPlaceholder={searchPlaceholder}
      config={config}
      isLoading={isLoading}
      pageCount={pageCount}
      rowCount={rowCount}
      actionBarActions={actionBarActions}
      rowActions={rowActions}
      getRowActionAriaLabel={getRowActionAriaLabel}
      onRowClick={onRowClick}
      getRowId={getRowId}
      className={className}
      tableClassName={tableClassName}
      emptyState={emptyState}
      toolbar={toolbar}
      tableState={tableState}
      devtoolsKey={devtoolsKey}
    />
  );
}
