// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, assert, describe, expect, it } from "vitest";

import { DataTable } from "../../../../../../packages/ui/components/shadcn/data-table/data-table";
import { DataTablePagination } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-pagination";
import {
  dataTableFeatures,
  useTable,
} from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";

import type { ColumnDef } from "../../../../../../packages/ui/components/shadcn/data-table/types";
import type { PaginationState } from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";

type Person = { id: string; name: string };

const people = (count: number): Person[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    name: `Person ${index}`,
  }));

const columns: ColumnDef<Person>[] = [{ accessorKey: "name", header: "Name" }];

afterEach(cleanup);

function renderPeople(
  count: number,
  overrides: Partial<React.ComponentProps<typeof DataTable<Person>>> = {},
) {
  return render(
    <DataTable<Person>
      columns={columns}
      data={people(count)}
      getRowId={(row) => row.id}
      searchColumnId="name"
      searchPlaceholder="Search names"
      {...overrides}
    />,
  );
}

function expectNoPageNavigation() {
  expect(screen.queryByText(/^Page \d+ of \d+$/)).toBeNull();
  expect(screen.queryByRole("button", { name: /^Go to .* page$/ })).toBeNull();
}

describe("shared pagination footer", () => {
  it("hides the whole footer when a search matches nothing", async () => {
    renderPeople(25);
    await screen.findByText("Page 1 of 3");

    fireEvent.change(screen.getByPlaceholderText("Search names"), {
      target: { value: "nobody here" },
    });

    await waitFor(() => expectNoPageNavigation());
    expect(
      screen.queryByRole("combobox", { name: "Rows per page" }),
    ).toBeNull();
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("hides the page counter, arrows and size picker when every row fits the smallest page", () => {
    renderPeople(7);

    expectNoPageNavigation();
    expect(
      screen.queryByRole("combobox", { name: "Rows per page" }),
    ).toBeNull();
    expect(screen.getByText("0 of 7 rows selected")).toBeTruthy();
  });

  it("keeps the size picker on one page while a smaller size would split the rows", async () => {
    renderPeople(12, {
      initialState: { pagination: { pageIndex: 0, pageSize: 20 } },
    });

    expectNoPageNavigation();
    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Rows per page" }),
    );
    const option = await screen.findByRole("option", { name: "10" });

    fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(option);

    await screen.findByText("Page 1 of 2");
    expect(
      screen.getByRole("button", { name: "Go to next page" }),
    ).toBeTruthy();
  });

  it("shows the counter and arrows when there is more than one page", () => {
    renderPeople(25);

    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Go to next page" }),
    ).toBeTruthy();
    expect(screen.getByText("0 of 25 rows selected")).toBeTruthy();
  });

  it("says row for one row and rows otherwise", () => {
    renderPeople(1);

    expect(screen.getByText("0 of 1 row selected")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select row" }));
    expect(screen.getByText("1 of 1 row selected")).toBeTruthy();
    expect(screen.queryByText(/row\(s\)/)).toBeNull();
  });

  it("keeps the selection count while a selected row stays in a one-page result", () => {
    renderPeople(3);

    const [first] = screen.getAllByRole("checkbox", { name: "Select row" });

    assert.isDefined(first);
    fireEvent.click(first);

    expect(screen.getByText("1 of 3 rows selected")).toBeTruthy();
    expectNoPageNavigation();
  });
});

function StrandedHarness({
  manual,
  rowCount,
  pageCount,
  initialPageIndex,
}: {
  manual: boolean;
  rowCount: number;
  pageCount?: number;
  initialPageIndex: number;
}) {
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: initialPageIndex,
    pageSize: 10,
  });

  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: people(rowCount),
    state: { pagination },
    onPaginationChange: setPagination,
    manualPagination: manual,
    pageCount,
    autoResetPageIndex: false,
  });

  return <DataTablePagination table={table} showSelectedCount={false} />;
}

describe("shared pagination footer recovery", () => {
  it("keeps the way back for a reader left past the last page after rows were removed", async () => {
    render(
      <StrandedHarness manual={false} rowCount={4} initialPageIndex={2} />,
    );

    const previous = screen.getByRole("button", {
      name: "Go to previous page",
    });

    expect(previous).toHaveProperty("disabled", false);

    fireEvent.click(screen.getByRole("button", { name: "Go to first page" }));

    await waitFor(() => expectNoPageNavigation());
  });

  it("keeps the arrows when a server table does not know its page count", () => {
    render(
      <StrandedHarness
        manual
        rowCount={10}
        pageCount={-1}
        initialPageIndex={0}
      />,
    );

    expect(screen.getByText("Page 1")).toBeTruthy();
    expect(screen.queryByText(/of -1/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Go to next page" }),
    ).toHaveProperty("disabled", false);
    expect(
      screen.getByRole("button", { name: "Go to last page" }),
    ).toHaveProperty("disabled", true);
  });

  it("hides the arrows on a server table's only page", () => {
    render(
      <StrandedHarness
        manual
        rowCount={6}
        pageCount={1}
        initialPageIndex={0}
      />,
    );

    expect(screen.queryByText(/^Page \d+ of \d+$/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Go to .* page$/ }),
    ).toBeNull();
  });
});
