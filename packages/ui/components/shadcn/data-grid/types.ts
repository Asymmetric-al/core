import type { RowFieldValue } from "../data-table/row-field";
import type { VirtualizationConfig } from "../data-table/types";

export type DataGridCellValue = RowFieldValue;

export type DataGridCellType =
  | "text"
  | "number"
  | "select"
  | "date"
  | "checkbox"
  | "file"
  | "readonly";

export interface DataGridColumnOption {
  label: string;
  value: string;
}

export interface DataGridColumn<TData> {
  id: string;
  header: string;
  accessorKey: keyof TData;
  cellType?: DataGridCellType;
  options?: DataGridColumnOption[];
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  editable?: boolean;
  canEdit?: (row: TData) => boolean;
  renderCell?: (row: TData) => React.ReactNode;
  cellLabel?: (row: TData) => string;
  required?: boolean;
  placeholder?: string;
  format?: (value: DataGridCellValue) => string;
  validate?: (value: DataGridCellValue) => boolean | string;
}

export interface DataGridCellPosition {
  rowIndex: number;
  columnId: string;
}

export interface DataGridSelection {
  start: DataGridCellPosition;
  end: DataGridCellPosition;
}

export interface DataGridState<TData> {
  data: TData[];
  selectedCells: DataGridCellPosition[];
  editingCell: DataGridCellPosition | null;
  copiedCells: { value: DataGridCellValue; position: DataGridCellPosition }[];
  undoStack: TData[][];
  redoStack: TData[][];
}

export interface DataGridConfig {
  label?: string;
  enableSelection?: boolean;
  enableEditing?: boolean;
  enableCopy?: boolean;
  enablePaste?: boolean;
  enableUndo?: boolean;
  enableSearch?: boolean;
  enableFilter?: boolean;
  enableSort?: boolean;
  enableRowAdd?: boolean;
  enableRowDelete?: boolean;
  enableColumnResize?: boolean;

  virtualization?: VirtualizationConfig;

  // Flat fields from before `virtualization`: virtualizeRows, rowHeight,
  // virtualOverscan and maxHeight are its fallbacks. headerHeight sizes the
  // header row; virtualizeColumns is read nowhere.
  virtualizeRows?: boolean;
  virtualizeColumns?: boolean;
  rowHeight?: number;
  virtualOverscan?: number;
  headerHeight?: number;
  maxHeight?: number | string;
}

export interface DataGridCallbacks<TData> {
  onCellChange?: (
    rowIndex: number,
    columnId: string,
    value: DataGridCellValue,
  ) => void;
  onRowAdd?: () => TData;
  onRowDelete?: (rowIndices: number[]) => void;
  onSelectionChange?: (selection: DataGridCellPosition[]) => void;
  onCopy?: (
    cells: { value: DataGridCellValue; position: DataGridCellPosition }[],
  ) => void;
  onPaste?: (data: string[][]) => void;
}

export const DEFAULT_ROW_HEIGHT = 44;
export const DEFAULT_HEADER_HEIGHT = 48;
export const DEFAULT_COLUMN_WIDTH = 150;

export type { ColumnDef, Row } from "../data-table/tanstack";
