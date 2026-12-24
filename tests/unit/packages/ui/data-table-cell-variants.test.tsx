import {
  dataTableFeatures,
  useTable,
} from "@asym/ui/components/shadcn/data-table/tanstack";
import type { Cell } from "@asym/ui/components/shadcn/data-table/tanstack";

import { renderToStaticMarkup } from "react-dom/server";
import { assert, describe, expect, it } from "vitest";

import {
  BadgeCell,
  DateCell,
  LinkCell,
  NumberCell,
  SelectCell,
} from "@asym/ui/components/shadcn/data-table";

type EmptyRow = Record<string, never>;

const emptyRow: EmptyRow = {};
const data = [emptyRow];

function isEmptyCell<TValue>(
  cell: Cell<EmptyRow> | Cell<EmptyRow, TValue | null>,
): cell is Cell<EmptyRow, TValue | null> {
  return (
    cell.column.id === "empty" &&
    cell.row.original === emptyRow &&
    cell.getValue() === null
  );
}

function emptyCell<TValue>(
  cell: Cell<EmptyRow> | Cell<EmptyRow, TValue | null>,
): Cell<EmptyRow, TValue | null> {
  if (!isEmptyCell(cell)) {
    throw new Error("Unexpected table column or cell value");
  }

  return cell;
}

function EmptyCell({ numeric = false }: { numeric?: boolean }) {
  const table = useTable({
    features: dataTableFeatures,
    data,
    columns: [{ id: "empty", accessorFn: () => null }],
  });

  const row = table.getRowModel().rows[0];
  assert.isDefined(row);
  const cell = row.getAllCells()[0];
  assert.isDefined(cell);

  return numeric ? (
    <NumberCell value={null} row={row} cell={emptyCell<number>(cell)} />
  ) : (
    <>
      <BadgeCell value={null} row={row} cell={emptyCell<string>(cell)} />
      <DateCell value={null} row={row} cell={emptyCell<Date | string>(cell)} />
      <LinkCell value={null} row={row} cell={emptyCell<string>(cell)} />
      <SelectCell
        value={null}
        row={row}
        cell={emptyCell<string>(cell)}
        options={[{ value: "active", label: "Active" }]}
      />
    </>
  );
}

describe("data-table cell variant empty states", () => {
  it("renders N/A for missing numeric values", () => {
    const markup = renderToStaticMarkup(<EmptyCell numeric />);

    expect(markup).toContain("N/A");
    expect(markup).not.toContain("&gt;,&lt;");
    expect(markup).not.toContain(">,<");
  });

  it("does not render comma placeholders for empty display variants", () => {
    const markup = renderToStaticMarkup(<EmptyCell />);

    expect(markup).toContain("N/A");
    expect(markup).not.toContain("&gt;,&lt;");
    expect(markup).not.toContain(">,<");
  });
});
