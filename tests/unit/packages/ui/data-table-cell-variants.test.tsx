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

function isEmptyCell(
  cell: Cell<EmptyRow> | Cell<EmptyRow, null>,
): cell is Cell<EmptyRow, null> {
  return (
    cell.column.id === "empty" &&
    cell.row.original === emptyRow &&
    cell.getValue() === null
  );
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

  if (!isEmptyCell(cell)) {
    throw new Error("Unexpected table column or cell value");
  }

  return numeric ? (
    <NumberCell value={null} row={row} cell={cell} />
  ) : (
    <>
      <BadgeCell value={null} row={row} cell={cell} />
      <DateCell value={null} row={row} cell={cell} />
      <LinkCell value={null} row={row} cell={cell} />
      <SelectCell
        value={null}
        row={row}
        cell={cell}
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
