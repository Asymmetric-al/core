"use client";

// Sanctioned boundary exception (see ../data-table/tanstack.ts): devtools
// adapter only.
import { useTanStackTableDevtools } from "@tanstack/react-table-devtools";
import {
  Plus,
  Trash2,
  Search,
  Copy,
  Clipboard,
  Undo,
  Redo,
} from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { Button } from "../button";
import { Checkbox } from "../checkbox";
import { DataGridCell, dataGridValidation } from "./data-grid-cell";
import {
  handleDataGridKeyboardCommand,
  activateDataGridCellFromKeyboard,
} from "./data-grid-keyboard";
import { runDetached } from "../../../lib/detached";
import { useDataTableVirtualization } from "../data-table/hooks/use-data-table-virtualization";
import { readRowField, rowFieldText } from "../data-table/row-field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../input-group";
import {
  DEFAULT_ROW_HEIGHT,
  DEFAULT_HEADER_HEIGHT,
  DEFAULT_COLUMN_WIDTH,
} from "./types";
import {
  dataTableFeatures,
  flexRender,
  useTable,
} from "../data-table/tanstack";
import type {
  ColumnDef,
  HeaderGroup,
  Row,
  RowData,
  SortingState,
} from "../data-table/tanstack";

import type {
  DataGridColumn,
  DataGridCellPosition,
  DataGridCellType,
  DataGridCellValue,
  DataGridConfig,
  DataGridCallbacks,
} from "./types";

interface DataGridProps<TData extends Record<string, unknown>> {
  data: TData[];
  columns: DataGridColumn<TData>[];
  config?: DataGridConfig;
  callbacks?: DataGridCallbacks<TData>;
  className?: string;
  /**
   * Unique TanStack Table devtools `key`. When set, the table registers with
   * TanStack Devtools (development builds only; the adapter no-ops in
   * production).
   */
  devtoolsKey?: string;
}

const EMPTY_DATA_GRID_CONFIG: DataGridConfig = {};

const EMPTY_DATA_GRID_CALLBACKS: DataGridCallbacks<never> = {};

type VirtualGridRow = { index: number; start: number; size: number };

function gridCellValue(
  gridData: RowData[],
  rowIndex: number,
  columnId: string,
): DataGridCellValue {
  const row = gridData[rowIndex];

  return row === undefined ? undefined : readRowField(row, columnId);
}

function pastedCellValue(
  cellType: DataGridCellType | undefined,
  value: string,
): DataGridCellValue {
  if (cellType === "number") {
    return Number.parseFloat(value) || 0;
  }

  return cellType === "checkbox" ? value.toLowerCase() === "true" : value;
}

function DataGridToolbar({
  enableSearch,
  globalFilter,
  onGlobalFilterChange,
  enableUndo,
  onUndo,
  canUndo,
  onRedo,
  canRedo,
  enableCopy,
  onCopy,
  canCopy,
  enablePaste,
  onPaste,
  canPaste,
  enableRowDelete,
  onDeleteRows,
  selectedRowCount,
  enableRowAdd,
  onAddRow,
}: {
  enableSearch: boolean;
  globalFilter: string;
  onGlobalFilterChange: (value: string) => void;
  enableUndo: boolean;
  onUndo: () => void;
  canUndo: boolean;
  onRedo: () => void;
  canRedo: boolean;
  enableCopy: boolean;
  onCopy: () => void;
  canCopy: boolean;
  enablePaste: boolean;
  onPaste: () => void;
  canPaste: boolean;
  enableRowDelete: boolean;
  onDeleteRows: () => void;
  selectedRowCount: number;
  enableRowAdd: boolean;
  onAddRow: () => void;
}) {
  if (!(
    enableSearch ||
    enableUndo ||
    enableCopy ||
    enablePaste ||
    enableRowDelete ||
    enableRowAdd
  )) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <div className="w-full sm:w-64">
        {enableSearch && (
          <InputGroup>
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              placeholder="Search..."
              aria-label="Search grid"
              value={globalFilter}
              onChange={(e) => onGlobalFilterChange(e.target.value)}
            />
          </InputGroup>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {enableUndo && (
          <>
            <Button
              variant="outline"
              size="icon"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label="Undo"
            >
              <Undo className="size-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo"
            >
              <Redo className="size-4" />
            </Button>
          </>
        )}
        {enableCopy && canCopy && (
          <Button variant="outline" size="sm" onClick={onCopy}>
            <Copy className="size-4 mr-2" />
            Copy
          </Button>
        )}
        {enablePaste && canPaste && (
          <Button variant="outline" size="sm" onClick={onPaste}>
            <Clipboard className="size-4 mr-2" />
            Paste
          </Button>
        )}
        {enableRowDelete && selectedRowCount > 0 && (
          <Button variant="destructive" size="sm" onClick={onDeleteRows}>
            <Trash2 className="size-4 mr-2" />
            Delete ({selectedRowCount})
          </Button>
        )}
        {enableRowAdd && (
          <Button variant="default" size="sm" onClick={onAddRow}>
            <Plus className="size-4 mr-2" />
            Add Row
          </Button>
        )}
      </div>
    </div>
  );
}

function DataGridViewport<TData extends Record<string, unknown>>({
  parentRef,
  maxHeight,
  totalSize,
  headerHeight,
  rowHeight,
  isVirtual,
  rows,
  virtualRows,
  selectedRows,
  headerGroups,
  onSelectCell,
  onActivateCell,
}: {
  parentRef: React.RefObject<HTMLDivElement | null>;
  maxHeight: number | string;
  totalSize: number;
  headerHeight: number;
  rowHeight: number;
  isVirtual: boolean;
  rows: Row<TData>[];
  virtualRows: VirtualGridRow[];
  selectedRows: Set<number>;
  headerGroups: HeaderGroup<TData>[];
  onSelectCell: (rowIndex: number, columnId: string) => void;
  onActivateCell: (rowIndex: number, columnId: string) => void;
}) {
  const growingRow: React.CSSProperties & { "--data-grid-row-height": string } =
    { "--data-grid-row-height": `${rowHeight}px` };

  return (
    <div
      ref={parentRef}
      className="overflow-auto scroll-px-1"
      style={{ maxHeight }}
    >
      <div
        className="relative"
        style={{
          height: `${totalSize + headerHeight}px`,
          width: "100%",
        }}
      >
        <div
          role="row"
          className="sticky top-0 z-10 flex border-b bg-muted/50"
          style={{ height: headerHeight }}
        >
          {headerGroups.map((headerGroup) =>
            headerGroup.headers.map((header) => (
              <div
                key={header.id}
                role="columnheader"
                className="flex shrink-0 items-center px-3 text-xs font-semibold text-muted-foreground border-r last:border-r-0"
                style={{
                  width: header.getSize(),
                  minWidth: header.column.columnDef.minSize,
                  maxWidth: header.column.columnDef.maxSize,
                }}
              >
                {flexRender(
                  header.column.columnDef.header,
                  header.getContext(),
                )}
              </div>
            )),
          )}
        </div>

        <div
          className="relative"
          style={isVirtual ? { height: `${totalSize}px` } : undefined}
        >
          {virtualRows.map((virtualRow) => {
            const row = rows[virtualRow.index];

            if (!row) {
              return null;
            }

            return (
              <div
                key={row.id}
                role="row"
                className={cn(
                  "flex border-b w-full",
                  isVirtual
                    ? "absolute top-0 left-0"
                    : "min-h-(--data-grid-row-height)",
                  "hover:bg-muted/20 transition-colors",
                  selectedRows.has(virtualRow.index) && "bg-primary/5",
                )}
                style={
                  isVirtual
                    ? {
                        height: rowHeight,
                        transform: `translateY(${virtualRow.start}px)`,
                      }
                    : growingRow
                }
              >
                {row.getVisibleCells().map((cell) => (
                  <div
                    key={cell.id}
                    role="gridcell"
                    tabIndex={0}
                    className="shrink-0 border-r last:border-r-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    style={{
                      width: cell.column.getSize(),
                      minWidth: cell.column.columnDef.minSize,
                      maxWidth: cell.column.columnDef.maxSize,
                    }}
                    onClick={() =>
                      onSelectCell(virtualRow.index, cell.column.id)
                    }
                    onKeyDown={(e) => {
                      activateDataGridCellFromKeyboard(e, () => {
                        onActivateCell(row.index, cell.column.id);
                      });
                    }}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DataGridSummary({
  rowCount,
  selectedRowCount,
  copiedRowCount,
}: {
  rowCount: number;
  selectedRowCount: number;
  copiedRowCount: number;
}) {
  return (
    <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-muted-foreground">
      <span>
        {rowCount} row{rowCount === 1 ? "" : "s"}
        {selectedRowCount > 0 && ` • ${selectedRowCount} selected`}
      </span>
      <span>{copiedRowCount > 0 && `${copiedRowCount} row(s) copied`}</span>
    </div>
  );
}

function copySelectedCellsToClipboard<TData extends Record<string, unknown>>({
  selectedCells,
  gridData,
  onCopy,
  setCopiedData,
}: {
  selectedCells: DataGridCellPosition[];
  gridData: TData[];
  onCopy?: DataGridCallbacks<TData>["onCopy"];
  setCopiedData: React.Dispatch<React.SetStateAction<string[][]>>;
}) {
  if (selectedCells.length === 0) {
    return;
  }

  const rowIndices = [...new Set(selectedCells.map((c) => c.rowIndex))].sort(
    (first, second) => first - second,
  );

  const columnIds = [...new Set(selectedCells.map((c) => c.columnId))];

  const copiedRows = rowIndices.map((rowIndex) =>
    columnIds.map((columnId) =>
      rowFieldText(gridCellValue(gridData, rowIndex, columnId)),
    ),
  );

  setCopiedData(copiedRows);
  onCopy?.(
    selectedCells.map((pos) => ({
      value: gridCellValue(gridData, pos.rowIndex, pos.columnId),
      position: pos,
    })),
  );

  const textData = copiedRows.map((row) => row.join("\t")).join("\n");
  navigator.clipboard.writeText(textData).catch(console.error);
}

async function pasteClipboardIntoGrid<TData extends Record<string, unknown>>({
  selectedCells,
  columns,
  saveToUndo,
  onPaste,
  setGridData,
}: {
  selectedCells: DataGridCellPosition[];
  columns: DataGridColumn<TData>[];
  saveToUndo: () => void;
  onPaste?: DataGridCallbacks<TData>["onPaste"];
  setGridData: React.Dispatch<React.SetStateAction<TData[]>>;
}) {
  if (selectedCells.length === 0) {
    return;
  }

  try {
    const text = await navigator.clipboard.readText();
    const rows = text.split("\n").map((row) => row.split("\t"));
    onPaste?.(rows);

    const startRow = Math.min(...selectedCells.map((c) => c.rowIndex));

    const startColIndex = columns.findIndex(
      (c) => c.id === selectedCells[0]?.columnId,
    );

    saveToUndo();
    setGridData((prev) => {
      const newData = [...prev];
      rows.forEach((row, rowOffset) => {
        const targetRowIndex = startRow + rowOffset;
        const existingRow = newData[targetRowIndex];

        if (!existingRow) {
          return;
        }

        row.forEach((value, colOffset) => {
          const targetCol = columns[startColIndex + colOffset];

          if (
            !targetCol ||
            !targetCol.editable ||
            targetCol.canEdit?.(existingRow) === false
          ) {
            return;
          }

          const columnId = targetCol.id;

          const newValue = pastedCellValue(targetCol.cellType, value);

          if (
            dataGridValidation(newValue, targetCol.required, targetCol.validate)
          ) {
            return;
          }

          newData[targetRowIndex] = {
            ...existingRow,
            [columnId]: newValue,
          };
        });
      });

      return newData;
    });
  } catch (error) {
    console.error("Failed to paste:", error);
  }
}

function buildDataGridColumns<TData extends Record<string, unknown>>({
  columns,
  enableSelection,
  enableEditing,
  selectedRows,
  rowCount,
  editingCell,
  selectedCells,
  setSelectedRows,
  setEditingCell,
  setSelectedCells,
  handleCellChange,
}: {
  columns: DataGridColumn<TData>[];
  enableSelection: boolean;
  enableEditing: boolean;
  selectedRows: Set<number>;
  rowCount: number;
  editingCell: DataGridCellPosition | null;
  selectedCells: DataGridCellPosition[];
  setSelectedRows: React.Dispatch<React.SetStateAction<Set<number>>>;
  setEditingCell: React.Dispatch<
    React.SetStateAction<DataGridCellPosition | null>
  >;
  setSelectedCells: React.Dispatch<
    React.SetStateAction<DataGridCellPosition[]>
  >;
  handleCellChange: (
    rowIndex: number,
    columnId: string,
    value: DataGridCellValue,
  ) => void;
}): ColumnDef<TData>[] {
  const cols: ColumnDef<TData>[] = [];

  if (enableSelection) {
    cols.push({
      id: "select",
      header: () => (
        <div className="flex items-center justify-center">
          <Checkbox
            aria-label="Select all rows"
            indeterminate={
              selectedRows.size > 0 && selectedRows.size < rowCount
            }
            checked={selectedRows.size === rowCount && rowCount > 0}
            onCheckedChange={(checked) => {
              if (checked) {
                setSelectedRows(
                  new Set(Array.from({ length: rowCount }, (_, i) => i)),
                );
              } else {
                setSelectedRows(new Set());
              }
            }}
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            aria-label={`Select row ${row.index + 1}`}
            checked={selectedRows.has(row.index)}
            onCheckedChange={(checked) => {
              setSelectedRows((prev) => {
                const next = new Set(prev);

                if (checked) {
                  next.add(row.index);
                } else {
                  next.delete(row.index);
                }

                return next;
              });
            }}
          />
        </div>
      ),
      size: 48,
    });
  }

  columns.forEach((col) => {
    cols.push({
      id: col.id,
      accessorFn: (original) => readRowField(original, String(col.accessorKey)),
      header: col.header,
      size: col.width ?? DEFAULT_COLUMN_WIDTH,
      minSize: col.minWidth,
      maxSize: col.maxWidth,
      cell: ({ row }) => {
        if (col.renderCell) {
          return col.renderCell(row.original);
        }

        const mayEdit =
          col.editable !== false &&
          enableEditing &&
          col.canEdit?.(row.original) !== false;

        const value = readRowField(row.original, String(col.accessorKey));
        const rowIndex = row.index;

        const isEditing =
          editingCell?.rowIndex === rowIndex &&
          editingCell?.columnId === col.id;

        const isSelected = selectedCells.some(
          (c) => c.rowIndex === rowIndex && c.columnId === col.id,
        );

        return (
          <DataGridCell
            label={
              col.cellLabel?.(row.original) ??
              `${col.header}, row ${rowIndex + 1}`
            }
            required={col.required}
            validate={col.validate}
            value={value}
            cellType={mayEdit ? (col.cellType ?? "text") : "readonly"}
            isEditing={isEditing}
            isSelected={isSelected}
            options={col.options}
            placeholder={col.placeholder}
            onChange={(newValue) =>
              handleCellChange(rowIndex, col.id, newValue)
            }
            onStartEdit={() => {
              if (mayEdit) {
                setEditingCell({ rowIndex, columnId: col.id });
                setSelectedCells([{ rowIndex, columnId: col.id }]);
              }
            }}
            onEndEdit={() => setEditingCell(null)}
          />
        );
      },
    });
  });

  return cols;
}

function useDataGridHistory<TData extends Record<string, unknown>>({
  enableUndo,
  gridData,
  setGridData,
}: {
  enableUndo: boolean;
  gridData: TData[];
  setGridData: React.Dispatch<React.SetStateAction<TData[]>>;
}) {
  const [undoStack, setUndoStack] = React.useState<TData[][]>([]);
  const [redoStack, setRedoStack] = React.useState<TData[][]>([]);

  const saveToUndo = React.useCallback(() => {
    if (enableUndo) {
      setUndoStack((prev) => [...prev.slice(-19), [...gridData]]);
      setRedoStack([]);
    }
  }, [gridData, enableUndo]);

  const handleUndo = React.useCallback(() => {
    if (undoStack.length > 0) {
      const previousState = undoStack.at(-1);

      if (previousState) {
        setRedoStack((prev) => [...prev, [...gridData]]);
        setUndoStack((prev) => prev.slice(0, -1));
        setGridData(previousState);
      }
    }
  }, [undoStack, setGridData, gridData]);

  const handleRedo = React.useCallback(() => {
    if (redoStack.length > 0) {
      const nextState = redoStack.at(-1);

      if (nextState) {
        setUndoStack((prev) => [...prev, [...gridData]]);
        setRedoStack((prev) => prev.slice(0, -1));
        setGridData(nextState);
      }
    }
  }, [redoStack, setGridData, gridData]);

  return { saveToUndo, handleUndo, handleRedo, undoStack, redoStack };
}

function useDataGridKeyboardCommands({
  enableCopy,
  handleCopy,
  enablePaste,
  handlePaste,
  enableUndo,
  handleRedo,
  handleUndo,
  enableRowDelete,
  selectedRows,
  handleDeleteRows,
}: {
  enableCopy: boolean;
  handleCopy: () => void;
  enablePaste: boolean;
  handlePaste: () => void;
  enableUndo: boolean;
  handleRedo: () => void;
  handleUndo: () => void;
  enableRowDelete: boolean;
  selectedRows: Set<number>;
  handleDeleteRows: () => void;
}) {
  const handleKeyDown = React.useCallback(
    (e: React.KeyboardEvent) =>
      handleDataGridKeyboardCommand(e, {
        enableCopy,
        handleCopy,
        enablePaste,
        handlePaste,
        enableUndo,
        handleRedo,
        handleUndo,
        enableRowDelete,
        selectedRows,
        handleDeleteRows,
      }),
    [
      enableCopy,
      enablePaste,
      enableUndo,
      enableRowDelete,
      handleCopy,
      handlePaste,
      handleUndo,
      handleRedo,
      handleDeleteRows,
      selectedRows,
    ],
  );

  return { handleKeyDown };
}

export function DataGrid<TData extends Record<string, unknown>>({
  data,
  columns,
  config = EMPTY_DATA_GRID_CONFIG,
  callbacks = EMPTY_DATA_GRID_CALLBACKS,
  className,
  devtoolsKey,
}: DataGridProps<TData>) {
  const {
    enableSelection = true,
    enableEditing = true,
    enableCopy = true,
    enablePaste = true,
    enableUndo = true,
    enableSearch = true,
    enableFilter = true,
    enableSort = true,
    enableRowAdd = true,
    enableRowDelete = true,
    virtualizeRows = true,
    rowHeight = DEFAULT_ROW_HEIGHT,
    virtualOverscan = 5,
    headerHeight = DEFAULT_HEADER_HEIGHT,
    maxHeight = 600,
  } = config;

  const {
    onCellChange,
    onRowAdd,
    onRowDelete,
    onSelectionChange,
    onCopy,
    onPaste,
  } = callbacks;

  const parentRef = React.useRef<HTMLDivElement>(null);
  const [gridData, setGridData] = React.useState<TData[]>(data);
  const [lastExternalData, setLastExternalData] = React.useState(data);

  if (data !== lastExternalData) {
    setLastExternalData(data);
    setGridData(data);
  }

  const [selectedCells, setSelectedCells] = React.useState<
    DataGridCellPosition[]
  >([]);

  const [editingCell, setEditingCell] =
    React.useState<DataGridCellPosition | null>(null);

  const [selectedRows, setSelectedRows] = React.useState<Set<number>>(
    new Set(),
  );

  const [globalFilter, setGlobalFilter] = React.useState("");
  const [sorting, setSorting] = React.useState<SortingState>([]);
  const [copiedData, setCopiedData] = React.useState<string[][]>([]);

  const { saveToUndo, handleUndo, handleRedo, undoStack, redoStack } =
    useDataGridHistory({ enableUndo, gridData, setGridData });

  const handleCellChange = React.useCallback(
    (rowIndex: number, columnId: string, value: DataGridCellValue) => {
      saveToUndo();
      setGridData((prev) => {
        const newData = [...prev];
        const existingRow = newData[rowIndex];

        if (existingRow) {
          newData[rowIndex] = { ...existingRow, [columnId]: value };
        }

        return newData;
      });
      onCellChange?.(rowIndex, columnId, value);
    },
    [saveToUndo, onCellChange],
  );

  const handleAddRow = React.useCallback(() => {
    saveToUndo();
    const newRow = onRowAdd?.();

    if (newRow) {
      setGridData((prev) => [...prev, newRow]);
    }
  }, [saveToUndo, onRowAdd]);

  const handleDeleteRows = React.useCallback(() => {
    if (selectedRows.size === 0) {
      return;
    }

    saveToUndo();
    const indices = [...selectedRows].sort((a, b) => b - a);
    setGridData((prev) => prev.filter((_, i) => !selectedRows.has(i)));
    onRowDelete?.(indices);
    setSelectedRows(new Set());
  }, [selectedRows, saveToUndo, onRowDelete]);

  const handleCopy = React.useCallback(() => {
    copySelectedCellsToClipboard({
      selectedCells,
      gridData,
      onCopy,
      setCopiedData,
    });
  }, [selectedCells, gridData, onCopy]);

  const handlePaste = React.useCallback(() => {
    runDetached(
      pasteClipboardIntoGrid({
        selectedCells,
        columns,
        saveToUndo,
        onPaste,
        setGridData,
      }),
    );
  }, [selectedCells, columns, saveToUndo, onPaste]);

  const { handleKeyDown } = useDataGridKeyboardCommands({
    enableCopy,
    handleCopy,
    enablePaste,
    handlePaste,
    enableUndo,
    handleRedo,
    handleUndo,
    enableRowDelete,
    selectedRows,
    handleDeleteRows,
  });

  const tableColumns: ColumnDef<TData>[] = React.useMemo(
    () =>
      buildDataGridColumns({
        columns,
        enableSelection,
        enableEditing,
        selectedRows,
        rowCount: gridData.length,
        editingCell,
        selectedCells,
        setSelectedRows,
        setEditingCell,
        setSelectedCells,
        handleCellChange,
      }),
    [
      columns,
      enableSelection,
      enableEditing,
      selectedRows,
      gridData.length,
      editingCell,
      selectedCells,
      setEditingCell,
      setSelectedCells,
      handleCellChange,
    ],
  );

  const table = useTable({
    features: dataTableFeatures,
    // Search uses the filtered stage even when column filters are disabled.
    // Grids display every supplied row rather than applying table pagination.
    manualFiltering: !(enableFilter || enableSearch),
    manualSorting: !enableSort,
    manualPagination: true,
    data: gridData,
    columns: tableColumns,
    // Devtools identity: registration is skipped unless a key exists.
    key: devtoolsKey,
    state: {
      sorting,
      globalFilter,
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
  });

  // Called unconditionally (hooks rules); `enabled` gates the registration,
  // and the adapter exports a no-op outside development builds.
  useTanStackTableDevtools(table, { enabled: Boolean(devtoolsKey) });

  const { rows } = table.getRowModel();

  const {
    config: resolvedVirtualization,
    virtualItems,
    totalSize,
    isEnabled,
  } = useDataTableVirtualization({
    count: rows.length,
    scrollElementRef: parentRef,
    virtualization: config.virtualization,
    legacy: {
      enabled: virtualizeRows,
      estimateSize: rowHeight,
      overscan: virtualOverscan,
      containerHeight: maxHeight,
    },
    defaults: {
      enabled: true,
      estimateSize: DEFAULT_ROW_HEIGHT,
      overscan: 5,
      containerHeight: 600,
    },
  });

  const virtualRows: VirtualGridRow[] = isEnabled
    ? virtualItems
    : rows.map((_, index) => ({
        index,
        start: index * resolvedVirtualization.estimateSize,
        size: resolvedVirtualization.estimateSize,
      }));

  const totalVirtualSize = isEnabled
    ? totalSize
    : rows.length * resolvedVirtualization.estimateSize;

  const selectCell = React.useCallback(
    (rowIndex: number, columnId: string) => {
      if (columnId === "select") {
        return;
      }

      setSelectedCells([{ rowIndex, columnId }]);
      onSelectionChange?.([{ rowIndex, columnId }]);
    },
    [onSelectionChange, setSelectedCells],
  );

  const activateCell = React.useCallback(
    (rowIndex: number, columnId: string) => {
      selectCell(rowIndex, columnId);

      if (columnId === "select" || !enableEditing) {
        return;
      }

      const column = columns.find((col) => col.id === columnId);

      const row = gridData[rowIndex];

      if (
        !column ||
        !row ||
        column.editable === false ||
        column.cellType === "readonly" ||
        column.renderCell ||
        column.canEdit?.(row) === false
      ) {
        return;
      }

      setEditingCell({ rowIndex, columnId });
    },
    [columns, gridData, enableEditing, selectCell, setEditingCell],
  );

  return (
    <div
      className={cn(
        "flex flex-col rounded-2xl border bg-card shadow-sm",
        className,
      )}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      role="grid"
      aria-label={config.label ?? "Data grid"}
    >
      <DataGridToolbar
        enableSearch={enableSearch}
        globalFilter={globalFilter}
        onGlobalFilterChange={setGlobalFilter}
        enableUndo={enableUndo}
        onUndo={handleUndo}
        canUndo={undoStack.length > 0}
        onRedo={handleRedo}
        canRedo={redoStack.length > 0}
        enableCopy={enableCopy}
        onCopy={handleCopy}
        canCopy={selectedCells.length > 0}
        enablePaste={enablePaste}
        onPaste={handlePaste}
        canPaste={copiedData.length > 0}
        enableRowDelete={enableRowDelete}
        onDeleteRows={handleDeleteRows}
        selectedRowCount={selectedRows.size}
        enableRowAdd={enableRowAdd}
        onAddRow={handleAddRow}
      />

      <DataGridViewport
        parentRef={parentRef}
        maxHeight={resolvedVirtualization.containerHeight}
        totalSize={totalVirtualSize}
        headerHeight={headerHeight}
        rowHeight={resolvedVirtualization.estimateSize}
        isVirtual={isEnabled}
        rows={rows}
        virtualRows={virtualRows}
        selectedRows={selectedRows}
        headerGroups={table.getHeaderGroups()}
        onSelectCell={selectCell}
        onActivateCell={activateCell}
      />

      <DataGridSummary
        rowCount={rows.length}
        selectedRowCount={selectedRows.size}
        copiedRowCount={copiedData.length}
      />
    </div>
  );
}
