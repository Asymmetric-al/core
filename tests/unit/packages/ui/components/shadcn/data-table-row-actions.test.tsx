// @vitest-environment jsdom

import { cleanup, renderHook, render, screen } from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import {
  dataTableFeatures,
  useTable,
} from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";

import { DataTableRowActions } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-row-actions";

type SampleRow = { id: string; name: string };

function sampleRow() {
  const { result } = renderHook(() =>
    useTable({
      features: dataTableFeatures,
      data: [{ id: "row-1", name: "Ada Lovelace" }],
      columns: [{ accessorKey: "name" }],
    }),
  );

  const row = result.current.getRowModel().rows[0];
  assert.isDefined(row);

  return row;
}

const actions = [{ label: "Edit", onClick: vi.fn() }];

afterEach(() => {
  cleanup();
});

describe("DataTableRowActions", () => {
  it("uses default aria-label when getAriaLabel is omitted", () => {
    render(<DataTableRowActions row={sampleRow()} actions={actions} />);

    expect(
      screen.getByRole("button", { name: "Open row actions" }),
    ).toBeTruthy();
  });

  it("uses contextual aria-label from getAriaLabel", () => {
    render(
      <DataTableRowActions<SampleRow>
        row={sampleRow()}
        actions={actions}
        getAriaLabel={(row) => `Row actions for ${row.original.name}`}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Row actions for Ada Lovelace" }),
    ).toBeTruthy();
  });

  it("falls back to the default label when getAriaLabel returns whitespace", () => {
    render(
      <DataTableRowActions
        row={sampleRow()}
        actions={actions}
        getAriaLabel={() => "   "}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Open row actions" }),
    ).toBeTruthy();
  });

  it("falls back to the default label when getAriaLabel returns an empty string", () => {
    render(
      <DataTableRowActions
        row={sampleRow()}
        actions={actions}
        getAriaLabel={() => ""}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Open row actions" }),
    ).toBeTruthy();
  });

  it("marks the decorative menu icon as aria-hidden", () => {
    const { container } = render(
      <DataTableRowActions row={sampleRow()} actions={actions} />,
    );

    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
  });
});
