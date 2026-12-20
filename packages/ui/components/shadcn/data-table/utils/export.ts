import { CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";
import { format } from "date-fns";

import { isBigInteger, isObjectValue, isText } from "../../../../lib/guards";
import { isRowFieldValue } from "../row-field";
import type { RowFieldValue } from "../row-field";
import type { Table, Row, RowData, Column } from "../tanstack";

export interface ExportRecord {
  readonly [key: string]: ExportCellValue;
}

export type ExportCellValue =
  | RowFieldValue
  | bigint
  | ExportRecord
  | ExportCellValue[];

function isExportCellValue(value: unknown): value is ExportCellValue {
  if (isRowFieldValue(value) || isBigInteger(value)) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isExportCellValue);
  }

  return isObjectValue(value) && Object.values(value).every(isExportCellValue);
}

export interface ExportOptions<TData> {
  filename?: string;
  includeHeaders?: boolean;
  delimiter?: string;
  columns?: string[];
  excludeColumns?: string[];
  formatters?: Record<string, (value: ExportCellValue, row: TData) => string>;
  onlySelected?: boolean;
  onlyFiltered?: boolean;
}

export interface ExportColumn {
  id: string;
  header: string;
}

function getColumnHeader<TData extends RowData>(column: Column<TData>): string {
  const columnDef = column.columnDef;

  if (isText(columnDef.header)) {
    return columnDef.header;
  }

  if (columnDef.meta?.label) {
    return columnDef.meta.label;
  }

  return column.id;
}

function getCellValue<TData extends RowData>(
  row: Row<TData>,
  columnId: string,
): ExportCellValue {
  const cell = row.getAllCells().find((c) => c.column.id === columnId);

  if (!cell) {
    return "";
  }

  const value = cell.getValue();

  if (isExportCellValue(value)) {
    return value;
  }

  return isObjectValue(value) ? JSON.stringify(value) : "";
}

function formatValue(value: ExportCellValue): string {
  if (value === null || value === undefined) {
    return "";
  }

  if (value instanceof Date) {
    return format(value, "yyyy-MM-dd HH:mm:ss");
  }

  if (isObjectValue(value)) {
    return JSON.stringify(value);
  }

  return String(value);
}

export function exportToCSV<TData extends RowData>(
  table: Table<TData>,
  options: ExportOptions<TData> = {},
): string {
  const {
    includeHeaders = true,
    delimiter = ",",
    columns: includeColumns,
    excludeColumns = ["select", "actions"],
    formatters = {},
    onlySelected = false,
    onlyFiltered = true,
  } = options;

  const allColumns = table.getAllLeafColumns();
  const excludeColumnIds = new Set(excludeColumns);
  const includeColumnIds = includeColumns ? new Set(includeColumns) : null;

  const exportColumns = allColumns.filter((column) => {
    if (excludeColumnIds.has(column.id)) {
      return false;
    }

    if (includeColumnIds && !includeColumnIds.has(column.id)) {
      return false;
    }

    if (!column.getIsVisible()) {
      return false;
    }

    return true;
  });

  let rows: Row<TData>[];

  if (onlySelected) {
    rows = table.getSelectedRowModel().rows;
  } else if (onlyFiltered) {
    rows = table.getFilteredRowModel().rows;
  } else {
    rows = table.getCoreRowModel().rows;
  }

  const lines: string[] = [];

  if (includeHeaders) {
    const headerRow = exportColumns
      .map((column) => csvSafeCell(getColumnHeader(column)))
      .join(delimiter);

    lines.push(headerRow);
  }

  for (const row of rows) {
    const values = exportColumns.map((column) => {
      const value = getCellValue(row, column.id);
      const formatter = formatters[column.id];

      if (formatter) {
        return csvSafeCell(formatter(value, row.original));
      }

      return csvSafeCell(formatValue(value));
    });

    lines.push(values.join(delimiter));
  }

  return lines.join("\n");
}

export function downloadCSV(csv: string, filename = "export.csv"): void {
  const blob = new Blob([CSV_UTF8_BOM + csv], {
    type: "text/csv;charset=utf-8;",
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute(
    "download",
    filename.endsWith(".csv") ? filename : `${filename}.csv`,
  );
  link.style.visibility = "hidden";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function exportTableToCSV<TData extends RowData>(
  table: Table<TData>,
  options: ExportOptions<TData> = {},
): void {
  const {
    filename = `export-${format(new Date(), "yyyy-MM-dd-HHmmss")}`,
    ...exportOptions
  } = options;

  const csv = exportToCSV(table, exportOptions);
  downloadCSV(csv, filename);
}

export function getExportableColumns<TData extends RowData>(
  table: Table<TData>,
): ExportColumn[] {
  return table.getAllLeafColumns().flatMap((column) =>
    ["select", "actions"].includes(column.id)
      ? []
      : [
          {
            id: column.id,
            header: getColumnHeader(column),
          },
        ],
  );
}

export function getExportRowCount<TData extends RowData>(
  table: Table<TData>,
  options: { onlySelected?: boolean; onlyFiltered?: boolean } = {},
): number {
  const { onlySelected = false, onlyFiltered = true } = options;

  if (onlySelected) {
    return table.getSelectedRowModel().rows.length;
  }

  if (onlyFiltered) {
    return table.getFilteredRowModel().rows.length;
  }

  return table.getCoreRowModel().rows.length;
}
