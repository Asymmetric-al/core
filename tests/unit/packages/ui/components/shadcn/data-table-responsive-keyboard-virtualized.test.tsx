// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DataTableResponsive } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-responsive";

import type { ColumnDef } from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";

type Gift = { id: string; name: string };

const data: Gift[] = Array.from({ length: 40 }, (_, index) => ({
  id: `gift-${index}`,
  name: `Gift ${index}`,
}));

const columns: ColumnDef<Gift>[] = [{ accessorKey: "name", header: "Name" }];

function Table() {
  return (
    <DataTableResponsive
      columns={columns}
      data={data}
      getRowId={(gift) => gift.id}
      config={{
        enableFilters: false,
        enablePagination: false,
        manualPagination: true,
        enableRowSelection: false,
        virtualization: {
          enabled: true,
          estimateSize: 56,
          overscan: 0,
          containerHeight: 560,
        },
      }}
    />
  );
}

function dataRows() {
  return [...document.querySelectorAll('tbody tr[role="row"]')];
}

function tabStopNames() {
  return dataRows()
    .filter((row) => row.getAttribute("tabindex") === "0")
    .map((row) => row.textContent);
}

function scrollToRow(index: number) {
  const viewport = document.querySelector(".overflow-y-auto");
  assert.instanceOf(viewport, HTMLElement);
  act(() => {
    viewport.scrollTop = index * 56;
    viewport.dispatchEvent(new Event("scroll"));
  });
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function viewportHeight(this: HTMLElement) {
      return this.classList.contains("overflow-y-auto") ? 560 : 0;
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DataTableResponsive row keyboard in a virtualized table", () => {
  it("keeps one mounted row in the tab order when the first row is scrolled away", () => {
    render(<Table />);
    scrollToRow(20);

    expect(dataRows()).toHaveLength(10);
    expect(tabStopNames()).toEqual(["Gift 20"]);
  });

  it("leaves the tab stop on the focused row while it is mounted", () => {
    render(<Table />);
    scrollToRow(20);

    const row = dataRows()[2];
    assert.instanceOf(row, HTMLElement);
    act(() => row.focus());

    expect(tabStopNames()).toEqual(["Gift 22"]);
  });

  it("hands the tab stop to a mounted row once the focused row is scrolled away", () => {
    const { rerender } = render(<Table />);
    const row = dataRows()[3];
    assert.instanceOf(row, HTMLElement);
    act(() => row.focus());
    expect(tabStopNames()).toEqual(["Gift 3"]);

    scrollToRow(20);
    rerender(<Table />);

    expect(tabStopNames()).toEqual(["Gift 20"]);
  });
});
