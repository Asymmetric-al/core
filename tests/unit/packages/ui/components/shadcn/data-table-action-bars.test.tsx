// @vitest-environment jsdom

import {
  act,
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

function createTable(rows: { id: string }[]) {
  const { result } = renderHook(() =>
    useTable({
      features: dataTableFeatures,
      data: rows,
      columns: [{ accessorKey: "id" }],
      getRowId: (row) => row.id,
      initialState: {
        pagination: { pageIndex: 0, pageSize: 1 },
        rowSelection: Object.fromEntries(rows.map(({ id }) => [id, true])),
      },
    }),
  );

  return result.current;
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
    const table = createTable([{ id: "row-1" }]);

    render(<DataTableActionBar table={table} />);

    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it.each([
    ["desktop", DataTableActionBar],
    ["floating", DataTableFloatingBar],
  ] as const)("clears selections across pages in the %s bar", (_, Bar) => {
    const rows = [{ id: "row-1" }, { id: "row-2" }];
    const onArchive = vi.fn<() => void>();
    const table = createTable(rows);

    render(
      <Bar
        table={table}
        actions={[{ label: "Archive", onClick: onArchive }]}
      />,
    );
    expect(table.getRowModel().rows).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(onArchive).toHaveBeenCalledWith(rows);

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();

    act(() => table.getRow("row-1").toggleSelected(true));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(onArchive).toHaveBeenLastCalledWith([{ id: "row-1" }]);
  });

  it("does not render placeholder default actions in the responsive floating bar", () => {
    const table = createTable([{ id: "row-1" }]);

    render(<DataTableFloatingBar table={table} />);

    expect(screen.getByText("1 selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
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
