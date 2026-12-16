// @vitest-environment jsdom

import {
  cleanup,
  renderHook,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dataTableFeatures,
  useTable,
} from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";
import { DataTableActionBar } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-action-bar";
import { DataTableFloatingBar } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-floating-bar";

function createTable(
  rows: { id: string }[],
  clearSelection = vi.fn<(selected?: boolean) => void>(),
) {
  const { result } = renderHook(() =>
    useTable({
      features: dataTableFeatures,
      data: rows,
      columns: [{ accessorKey: "id" }],
      getRowId: (row) => row.id,
      initialState: {
        rowSelection: Object.fromEntries(rows.map(({ id }) => [id, true])),
      },
    }),
  );

  const table = result.current;
  table.toggleAllPageRowsSelected = clearSelection;

  return table;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("data table action bars", () => {
  it("does not render placeholder default actions in the desktop action bar", () => {
    const clearSelection = vi.fn<(selected?: boolean) => void>();
    const table = createTable([{ id: "row-1" }], clearSelection);

    render(<DataTableActionBar table={table} />);

    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(clearSelection).toHaveBeenCalledWith(false);
  });

  it("passes selected rows to caller-provided desktop actions", () => {
    const selectedRows = [{ id: "row-1" }, { id: "row-2" }];
    const onArchive = vi.fn<() => void>();
    const table = createTable(selectedRows);

    render(
      <DataTableActionBar
        table={table}
        actions={[{ label: "Archive", onClick: onArchive }]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(onArchive).toHaveBeenCalledWith(selectedRows);
  });

  it("does not render placeholder default actions in the responsive floating bar", () => {
    const clearSelection = vi.fn<(selected?: boolean) => void>();
    const table = createTable([{ id: "row-1" }], clearSelection);

    render(<DataTableFloatingBar table={table} />);

    expect(screen.getByText("1 selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(clearSelection).toHaveBeenCalledWith(false);
  });

  it("passes selected rows to caller-provided floating bar actions", () => {
    const selectedRows = [{ id: "row-1" }, { id: "row-2" }];
    const onExport = vi.fn<() => void>();
    const table = createTable(selectedRows);

    render(
      <DataTableFloatingBar
        table={table}
        actions={[{ label: "Export CSV", onClick: onExport }]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(onExport).toHaveBeenCalledWith(selectedRows);
  });

  it("keeps floating actions named when responsive text is hidden", () => {
    render(
      <DataTableFloatingBar
        table={createTable([{ id: "row-1" }])}
        actions={[{ label: "Archive selected", onClick: vi.fn<() => void>() }]}
      />,
    );
    const label = screen.getByText("Archive selected");
    label.style.display = "none";
    expect(
      screen.getByRole("button", { name: "Archive selected" }),
    ).toBeTruthy();
  });
});
