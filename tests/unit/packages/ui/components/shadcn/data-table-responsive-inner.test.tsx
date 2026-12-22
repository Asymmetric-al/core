// @vitest-environment jsdom

import type { ColumnDef } from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataTableResponsive } from "../../../../../../packages/ui/components/shadcn/data-table/data-table-responsive";

type Person = {
  id: string;
  name: string;
};

function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;

  type Change = Pick<MediaQueryListEvent, "matches" | "media">;

  const listeners = new Set<(event: Change) => void>();

  const matchMedia = vi.fn((query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    onchange: null,
    addEventListener: (type: string, listener: (event: Change) => void) => {
      if (type === "change") {
        listeners.add(listener);
      }
    },
    removeEventListener: (type: string, listener: (event: Change) => void) => {
      if (type === "change") {
        listeners.delete(listener);
      }
    },
    addListener: (listener: (event: Change) => void) => {
      listeners.add(listener);
    },
    removeListener: (listener: (event: Change) => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: () => true,
  }));

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMedia,
  });

  return {
    matchMedia,
    setMatches(nextMatches: boolean) {
      matches = nextMatches;

      const event = {
        matches,
        media: "(max-width: 767px)",
      } satisfies Change;

      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

const columns: ColumnDef<Person>[] = [
  {
    accessorKey: "name",
    header: "Name",
  },
];

const data: Person[] = [{ id: "person-1", name: "Ada Lovelace" }];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DataTableResponsive empty states", () => {
  const config = {
    enableFilters: false,
    enablePagination: false,
    enableRowSelection: false,
  };

  it.each([false, true])(
    "keeps unfiltered and custom content distinct from search misses (mobile %s)",
    (mobile) => {
      installMatchMedia(mobile);
      const props = { columns, config, data: [] };
      const { rerender } = render(<DataTableResponsive {...props} />);

      expect(screen.getByText("Nothing to show")).toBeTruthy();
      expect(screen.queryByText(/search|filter/i)).toBeNull();

      const search = {
        columns,
        config: { ...config, enableFilters: true },
        data,
        searchColumnId: "name",
        state: { columnFilters: [{ id: "name", value: "Grace" }] },
      };

      rerender(<DataTableResponsive {...search} />);
      expect(screen.getByText("No matches for this search")).toBeTruthy();

      rerender(
        <DataTableResponsive
          {...search}
          emptyState={<p>No workers match</p>}
        />,
      );
      expect(screen.getByText("No workers match")).toBeTruthy();
      expect(screen.queryByText("No matches for this search")).toBeNull();
    },
  );

  it("recognizes advanced filtering before rows reach the table", () => {
    installMatchMedia(false);
    render(
      <DataTableResponsive
        columns={columns}
        data={data}
        config={{ ...config, enableAdvancedFilters: true }}
        initialState={{
          advancedFilter: {
            logic: "and",
            conditions: [
              { id: "1", field: "name", operator: "contains", value: "Grace" },
            ],
            groups: [],
          },
        }}
      />,
    );

    expect(screen.getByText("No matches for these filters")).toBeTruthy();
  });
});

describe("DataTableResponsive accessible name", () => {
  const config = {
    enableFilters: false,
    enablePagination: false,
    enableRowSelection: false,
  };

  it("names the table region and the table from the label", () => {
    installMatchMedia(false);

    render(
      <DataTableResponsive
        columns={columns}
        data={data}
        label="Giving history"
        config={config}
      />,
    );

    const region = screen.getByRole("region", { name: "Giving history" });
    expect(
      within(region).getByRole("grid", { name: "Giving history" }),
    ).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Data table" })).toBeNull();
  });

  it('falls back to "Data table" when no label is given', () => {
    installMatchMedia(false);

    render(
      <DataTableResponsive columns={columns} data={data} config={config} />,
    );

    const region = screen.getByRole("region", { name: "Data table" });
    expect(
      within(region).getByRole("grid", { name: "Data table" }),
    ).toBeTruthy();
  });
});

describe("DataTableResponsive mobile mode", () => {
  it("does not warn when modern virtualization config relies on internal defaults", async () => {
    installMatchMedia(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    render(
      <DataTableResponsive
        columns={columns}
        data={data}
        config={{
          enableFilters: false,
          enablePagination: false,
          enableRowSelection: false,
          virtualization: {
            enabled: true,
            estimateSize: 84,
            overscan: 8,
            containerHeight: 640,
          },
        }}
      />,
    );

    await act(async () => {});

    const overlapWarnings = warn.mock.calls.filter(([message]) =>
      String(message).includes(
        "useDataTableVirtualization received overlapping modern",
      ),
    );

    expect(overlapWarnings).toHaveLength(0);
  });

  it("switches from table view to card view when the mobile media query starts matching", async () => {
    const media = installMatchMedia(false);

    render(
      <DataTableResponsive
        columns={columns}
        data={data}
        config={{
          enableFilters: false,
          enablePagination: false,
          enableRowSelection: false,
          mobileBreakpoint: 768,
        }}
        mobileCardConfig={{ primaryField: "name" }}
      />,
    );

    expect(media.matchMedia).toHaveBeenCalledWith("(max-width: 767px)");
    expect(screen.getByRole("region", { name: "Data table" })).toBeTruthy();

    act(() => {
      media.setMatches(true);
    });

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Data table" })).toBeNull();
    });
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
  });
});
