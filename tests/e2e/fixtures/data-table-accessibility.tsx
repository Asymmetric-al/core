import * as React from "react";
import { createRoot } from "react-dom/client";

import {
  DataGridPanel,
  dataGridFeatures,
  useTable as useGridTable,
} from "../../../packages/ui/components/data-grid-panel";
import { useDataTableVirtualization } from "../../../packages/ui/components/shadcn/data-table/hooks/use-data-table-virtualization";
import { getColumnResizingTableOptions } from "../../../packages/ui/components/shadcn/data-table/hooks/column-resizing-options";
import {
  ColumnResizeHandle,
  useColumnResizing,
} from "../../../packages/ui/components/shadcn/data-table/hooks/use-column-resizing";
import { DataTablePagination } from "../../../packages/ui/components/shadcn/data-table/data-table-pagination";
import { DataTableToolbarResponsive } from "../../../packages/ui/components/shadcn/data-table/data-table-toolbar-responsive";
import {
  dataTableFeatures,
  flexRender,
  useTable,
} from "../../../packages/ui/components/shadcn/data-table/tanstack";
import type {
  ColumnDef,
  ColumnFiltersState,
  ColumnVisibilityState,
  PaginationState,
} from "../../../packages/ui/components/shadcn/data-table/tanstack";

interface Person {
  id: string;
  name: string;
  city: string;
}

const people: Person[] = [
  { id: "1", name: "Alice", city: "London" },
  { id: "2", name: "Bob", city: "Paris" },
  { id: "3", name: "Charlie", city: "Bangkok" },
  { id: "4", name: "Diana", city: "Seattle" },
  { id: "5", name: "Eli", city: "Tokyo" },
  { id: "6", name: "Frida", city: "Berlin" },
];

const columns: ColumnDef<Person>[] = [
  { accessorKey: "name", header: "Name", meta: { label: "Name" } },
  { accessorKey: "city", header: "City", meta: { label: "City" } },
];

const pageSizes = [2, 4, 6];

function DataTableAccessibilityFixture() {
  const [pagination, setPagination] = React.useState<PaginationState>({
    pageIndex: 0,
    pageSize: 2,
  });

  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  );

  const [columnVisibility, setColumnVisibility] =
    React.useState<ColumnVisibilityState>({});

  const [pending, setPending] = React.useState(false);
  const [refreshes, setRefreshes] = React.useState(0);
  const [exports, setExports] = React.useState(0);

  const table = useTable({
    features: dataTableFeatures,
    data: people,
    columns,
    getRowId: (row) => row.id,
    state: { pagination, columnFilters, columnVisibility },
    onPaginationChange: setPagination,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
  });

  return (
    <main className="grid grid-cols-1 gap-6 p-4">
      <h1>Table controls</h1>
      <button type="button" data-testid="before-table-controls">
        Before table controls
      </button>
      <div data-testid="toolbar">
        <DataTableToolbarResponsive
          table={table}
          searchKey="name"
          searchPlaceholder="Search people"
          enableExport
          onExport={() => setExports((value) => value + 1)}
          onRefresh={() => setRefreshes((value) => value + 1)}
          urlStatePending={pending}
          isLoading={pending}
        />
      </div>
      <div data-testid="pagination">
        <DataTablePagination
          table={table}
          pageSizes={pageSizes}
          urlStatePending={pending}
        />
      </div>
      <ul aria-label="Visible people">
        {table.getRowModel().rows.map((row) => (
          <li key={row.id}>{row.original.name}</li>
        ))}
      </ul>
      <output data-testid="visible-columns">
        {table
          .getVisibleLeafColumns()
          .map((column) => column.id)
          .join(",")}
      </output>
      <output data-testid="refreshes">{refreshes}</output>
      <output data-testid="exports">{exports}</output>
      <button type="button" onClick={() => setPending((value) => !value)}>
        Toggle pending
      </button>
      <section aria-label="Second pagination">
        <DataTablePagination
          table={table}
          pageSizes={pageSizes}
          showSelectedCount={false}
          urlStatePending={pending}
        />
      </section>
    </main>
  );
}

const gridPeople = Array.from({ length: 60 }, (_, id) => ({
  id,
  name: `Person ${id + 1}`,
}));

function RecordGridFixture() {
  const [pagination, setPagination] = React.useState({
    pageIndex: 0,
    pageSize: 10,
  });

  const table = useGridTable({
    features: dataGridFeatures,
    data: gridPeople,
    columns: [{ accessorKey: "name", header: "Name" }],
    state: { pagination },
    onPaginationChange: setPagination,
  });

  return (
    <main className="p-4">
      <h1>Table controls</h1>
      <DataGridPanel
        table={table}
        label="People"
        recordCount={gridPeople.length}
        pagination={{ sizes: [5, 10, 25] }}
        renderMobileRow={(row) => <span>{row.original.name}</span>}
      />
    </main>
  );
}

function ResizableTable() {
  const sizing = useColumnResizing();

  const table = useTable({
    features: dataTableFeatures,
    data: people,
    columns: [
      {
        accessorKey: "name",
        header: "Name",
        size: 180,
        minSize: 88,
        maxSize: 255,
      },
      { accessorKey: "city", header: "City", size: 120, enableResizing: false },
    ],
    ...getColumnResizingTableOptions(),
    state: { columnSizing: sizing.columnSizing },
  });

  return (
    <main className="p-4">
      <h1>Table controls</h1>
      <button type="button">Before table</button>
      <table className="table-fixed" style={{ width: table.getTotalSize() }}>
        <thead>
          <tr>
            {table.getFlatHeaders().map((header) => (
              <th
                key={header.id}
                className="relative h-12"
                style={{ width: header.getSize() }}
              >
                {flexRender(
                  header.column.columnDef.header,
                  header.getContext(),
                )}
                <ColumnResizeHandle {...sizing.getResizeHandleProps(header)} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Alice</td>
            <td>London</td>
          </tr>
        </tbody>
      </table>
      <button type="button">After table</button>
    </main>
  );
}

function MeasuredRows() {
  const scrollElementRef = React.useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = React.useState<number | null>(null);

  const { virtualItems, virtualizer, totalSize } = useDataTableVirtualization({
    count: 80,
    scrollElementRef,
    virtualization: { enabled: true, estimateSize: 40, overscan: 2 },
  });

  return (
    <div ref={scrollElementRef} style={{ height: 240, overflow: "auto" }}>
      <div
        style={{ height: totalSize, position: "relative" }}
        data-testid="rows"
      >
        {virtualItems.map((row) => (
          <button
            key={row.key}
            type="button"
            ref={virtualizer.measureElement}
            data-index={row.index}
            aria-expanded={expanded === row.index}
            onClick={() =>
              setExpanded(expanded === row.index ? null : row.index)
            }
            style={{
              position: "absolute",
              top: row.start,
              height: expanded === row.index ? 88 : 40,
            }}
          >
            Person {row.index + 1}
          </button>
        ))}
      </div>
    </div>
  );
}

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

function FixtureRoot({ mount }: { mount: Element }) {
  if (mount.hasAttribute("data-resize")) {
    return <ResizableTable />;
  }

  if (mount.hasAttribute("data-grid")) {
    return <RecordGridFixture />;
  }

  if (mount.hasAttribute("data-measured-rows")) {
    return <MeasuredRows />;
  }

  return <DataTableAccessibilityFixture />;
}

createRoot(root).render(<FixtureRoot mount={root} />);
