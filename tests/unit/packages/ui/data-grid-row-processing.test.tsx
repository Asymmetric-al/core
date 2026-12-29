// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DataGrid } from "../../../../packages/ui/components/shadcn/data-grid/data-grid";

const rows = Array.from({ length: 15 }, (_, index) => ({
  id: `donor-${index}`,
  name: `Donor ${index}`,
}));

const columns = [{ id: "name", header: "Name", accessorKey: "name" as const }];

afterEach(cleanup);

describe("DataGrid row processing", () => {
  it("keeps the focused editor mounted while only the selection callback changes", () => {
    const changes: string[] = [];

    const config = {
      enableSelection: false,
      virtualization: { enabled: false },
    };

    const grid = (name: string) => (
      <DataGrid
        data={rows}
        columns={columns}
        config={config}
        callbacks={{
          onSelectionChange: () => {
            changes.push(name);
          },
        }}
      />
    );

    const view = render(grid("first"));

    fireEvent.keyDown(screen.getByRole("gridcell", { name: "Donor 0" }), {
      key: "Enter",
    });

    const input = screen.getByRole("textbox", { name: "Name, row 1" });

    expect(document.activeElement).toBe(input);
    view.rerender(grid("second"));
    expect(screen.getByRole("textbox", { name: "Name, row 1" })).toBe(input);
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(screen.getByRole("gridcell", { name: "Donor 1" }), {
      key: "Enter",
    });
    expect(changes).toEqual(["first", "second"]);
  });

  it("lets a row grow with its text when rows are not virtualized", () => {
    render(
      <DataGrid
        data={rows.slice(0, 1)}
        columns={columns}
        config={{
          enableSelection: false,
          virtualization: { enabled: false, estimateSize: 76 },
        }}
      />,
    );

    const row = screen.getByRole("gridcell", { name: "Donor 0" }).parentElement;

    expect(row?.style.height).toBe("");
    expect(row?.style.getPropertyValue("--data-grid-row-height")).toBe("76px");
    expect(row?.className).toContain("min-h-(--data-grid-row-height)");
  });

  it("keeps every supplied row visible without pagination and searches when filters are disabled", () => {
    render(
      <DataGrid
        data={rows}
        columns={columns}
        config={{
          enableSearch: true,
          enableFilter: false,
          enableSort: false,
          enableSelection: false,
          enableEditing: false,
          virtualization: { enabled: false },
        }}
      />,
    );

    const headerRow = screen
      .getByRole("columnheader", { name: "Name" })
      .closest('[role="row"]');

    expect(headerRow).not.toBeNull();

    const dataRows = () =>
      screen.getAllByRole("row").filter((row) => row !== headerRow);

    expect(dataRows()).toHaveLength(15);

    for (const row of rows) {
      expect(screen.getByText(row.name)).toBeDefined();
    }

    expect(screen.getByText("15 rows")).toBeDefined();

    fireEvent.change(screen.getByRole("textbox", { name: "Search grid" }), {
      target: { value: "Donor 14" },
    });

    expect(dataRows()).toHaveLength(1);
    expect(screen.getByText("Donor 14")).toBeDefined();
    expect(screen.getByText("1 row")).toBeDefined();

    for (const row of rows.slice(0, 14)) {
      expect(screen.queryByText(row.name)).toBeNull();
    }
  });
});

describe("DataGrid commit and focus", () => {
  it("validates a draft, cancels with Escape and commits a correction exactly once on Enter", () => {
    const changes: unknown[] = [];
    render(
      <DataGrid
        data={rows.slice(0, 2)}
        columns={[
          {
            id: "name",
            header: "Name",
            accessorKey: "name",
            required: true,
            validate: (value) => value !== "bad" || "Choose a different name.",
            canEdit: (row) => row.id === "donor-0",
          },
        ]}
        config={{
          enableSelection: false,
          enableSearch: false,
          virtualization: { enabled: false },
        }}
        callbacks={{
          onCellChange: (_index, _column, value) => {
            changes.push(value);
          },
        }}
      />,
    );

    const start = () => {
      fireEvent.keyDown(screen.getByRole("gridcell", { name: "Donor 0" }), {
        key: "Enter",
      });

      return screen.getByRole("textbox", { name: "Name, row 1" });
    };

    const first = start();
    fireEvent.change(first, { target: { value: "" } });
    fireEvent.keyDown(first, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toMatch(/required/i);
    fireEvent.change(first, { target: { value: "bad" } });
    fireEvent.keyDown(first, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Choose a different name.",
    );
    fireEvent.keyDown(first, { key: "Escape" });
    expect(changes).toEqual([]);
    expect(document.activeElement).toBe(
      screen.getByRole("gridcell", { name: "Donor 0" }),
    );
    const second = start();
    fireEvent.change(second, { target: { value: "Edited" } });
    expect(changes).toEqual([]);
    fireEvent.keyDown(second, { key: "Enter" });
    expect(changes).toEqual(["Edited"]);
    expect(document.activeElement).toBe(
      screen.getByRole("gridcell", { name: "Edited" }),
    );
    fireEvent.keyDown(screen.getByRole("gridcell", { name: "Donor 1" }), {
      key: "Enter",
    });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
