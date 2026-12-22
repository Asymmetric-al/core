import type { RowData, Table } from "./tanstack";

export const EMPTY_TABLE_MESSAGE = "Nothing to show";

export function dataTableEmptyMessage<TData extends RowData>(
  table: Table<TData>,
  searchColumnId?: string,
  hasAdvancedFilters = false,
) {
  if (table.getPageCount() !== 0) {
    return EMPTY_TABLE_MESSAGE;
  }

  const active = table.state.columnFilters.filter(
    ({ value }) =>
      value !== undefined &&
      value !== null &&
      value !== "" &&
      (!Array.isArray(value) || value.length > 0),
  );

  if (hasAdvancedFilters || active.some(({ id }) => id !== searchColumnId)) {
    return "No matches for these filters";
  }

  return active.length > 0 ? "No matches for this search" : EMPTY_TABLE_MESSAGE;
}
