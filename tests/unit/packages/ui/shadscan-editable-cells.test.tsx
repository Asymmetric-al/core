// @vitest-environment jsdom

import { cleanup, renderHook, render, screen } from "@testing-library/react";
import { assert, afterEach, expect, test } from "vitest";
import { NumberCell } from "../../../../packages/ui/components/shadcn/data-table/cell-variants/number-cell";
import { TextCell } from "../../../../packages/ui/components/shadcn/data-table/cell-variants/text-cell";

import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";
import type { Cell } from "../../../../packages/ui/components/shadcn/data-table/tanstack";

type Gift = { amount: number; name: string };

const data: Gift[] = [{ amount: 10, name: "Conrad" }];

const columns = [
  { accessorKey: "amount", meta: { label: "Gift amount" } },
  { accessorKey: "name", meta: { label: "Partner name" } },
];

function giftRow() {
  const { result } = renderHook(() =>
    useTable({ features: dataTableFeatures, data, columns }),
  );

  const row = result.current.getRowModel().rows[0];
  assert.isDefined(row);

  return row;
}

function isAmount(
  cell: Cell<Gift> | Cell<Gift, number | null>,
): cell is Cell<Gift, number | null> {
  return (
    cell.column.id === "amount" && cell.getValue() === cell.row.original.amount
  );
}

function isName(
  cell: Cell<Gift> | Cell<Gift, string | null>,
): cell is Cell<Gift, string | null> {
  return (
    cell.column.id === "name" && cell.getValue() === cell.row.original.name
  );
}

afterEach(cleanup);

test("names the numeric editor with its table column rather than only a placeholder", () => {
  const row = giftRow();
  const cell = row.getAllCells()[0];
  assert.isDefined(cell);

  if (!isAmount(cell)) {
    throw new Error("Unexpected table column or cell value");
  }

  render(<NumberCell value={10} isEditing cell={cell} row={row} />);
  expect(
    screen.getByRole("textbox", { name: "Edit Gift amount" }),
  ).toBeTruthy();
});

test.each([false, true])(
  "names the text editor through its shared props at multiline=%s",
  (multiline) => {
    const row = giftRow();
    const cell = row.getAllCells()[1];
    assert.isDefined(cell);

    if (!isName(cell)) {
      throw new Error("Unexpected table column or cell value");
    }

    render(
      <TextCell
        value="Conrad"
        isEditing
        multiline={multiline}
        cell={cell}
        row={row}
      />,
    );
    expect(
      screen.getByRole("textbox", { name: "Edit Partner name" }),
    ).toBeTruthy();
  },
);
