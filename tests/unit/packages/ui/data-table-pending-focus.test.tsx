// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { DataTablePagination } from "../../../../packages/ui/components/shadcn/data-table/data-table-pagination";
import { DataTableToolbar } from "../../../../packages/ui/components/shadcn/data-table/data-table-toolbar";
import { DataTableToolbarResponsive } from "../../../../packages/ui/components/shadcn/data-table/data-table-toolbar-responsive";
import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

import type {
  ColumnFiltersState,
  PaginationState,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

vi.mock("../../../../packages/ui/components/shadcn/drawer", () => ({
  Drawer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerDescription: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
  DrawerFooter: ({ children, className }: React.ComponentProps<"div">) => (
    <div className={className}>{children}</div>
  ),
  DrawerHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
  DrawerTrigger: ({
    render: trigger,
    children,
  }: {
    render?: React.ReactElement;
    children?: React.ReactNode;
  }) => trigger ?? children,
  DrawerVirtualKeyboardProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => children,
}));

const rows = Array.from({ length: 8 }, (_, i) => ({
  id: String(i),
  name: `Ada ${i}`,
}));

const columns = [{ accessorKey: "name", header: "Name" }];

const ignoreAction = () => {};

function Harness({
  kind = "pagination",
  search = false,
  facets = true,
  transition = true,
  delayPending = false,
  delayedRefresh = false,
  onAction = ignoreAction,
}: {
  kind?: "pagination" | "standard" | "responsive";
  search?: boolean;
  facets?: boolean;
  transition?: boolean;
  delayPending?: boolean;
  delayedRefresh?: boolean;
  onAction?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 4,
  });

  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([
    { id: "name", value: "Ada" },
  ]);

  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: rows,
    state: { pagination, columnFilters },
    onPaginationChange: (updater) => {
      onAction();
      setPagination(updater);

      if (transition) {
        if (delayPending) {
          setTimeout(() => setPending(true), 0);
        } else {
          setPending(true);
        }
      }
    },
    onColumnFiltersChange: (updater) => {
      onAction();
      setColumnFilters(updater);

      if (transition) {
        if (delayPending) {
          setTimeout(() => setPending(true), 0);
        } else {
          setPending(true);
        }
      }
    },
    autoResetPageIndex: false,
  });

  function chrome() {
    if (kind === "pagination") {
      return <DataTablePagination table={table} urlStatePending={pending} />;
    }

    if (kind === "standard") {
      return (
        <DataTableToolbar
          table={table}
          searchKey={search ? "name" : undefined}
          searchPlaceholder="Search partners"
          urlStatePending={pending}
        />
      );
    }

    return (
      <DataTableToolbarResponsive
        table={table}
        searchKey={search ? "name" : undefined}
        searchPlaceholder="Search partners"
        filterFields={
          facets
            ? [
                {
                  id: "name",
                  label: "Names",
                  options: [{ value: "Ada", label: "Ada" }],
                },
              ]
            : []
        }
        urlStatePending={pending}
        isLoading={loading}
        onRefresh={() => {
          onAction();

          if (transition) {
            if (delayedRefresh) {
              setTimeout(() => setLoading(true), 0);
            } else {
              setLoading(true);
            }
          }
        }}
      />
    );
  }

  return (
    <>
      <button type="button" onClick={() => setPending(true)}>
        Unrelated URL transition
      </button>
      <button type="button" onClick={() => setLoading(true)}>
        Background load
      </button>
      <button
        type="button"
        onClick={() => {
          setPending(false);
          setLoading(false);
        }}
      >
        Finish
      </button>
      <button
        type="button"
        onClick={() => setColumnFilters([{ id: "name", value: "Ada" }])}
      >
        Restore filters
      </button>
      <div data-testid="chrome">{chrome()}</div>
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  if (!("scrollIntoView" in Element.prototype)) {
    Object.assign(Element.prototype, { scrollIntoView: () => {} });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name, exact: true }));
}

function expectPendingControl(control: HTMLElement, onAction: () => void) {
  expect(document.activeElement).toBe(control);
  expect(control.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(control);
  expect(onAction).toHaveBeenCalledOnce();
}

describe("table chrome pending focus ownership", () => {
  it.each([
    ["mobile search", "Reset", false, false],
    ["mobile trigger", "Reset", true, false],
    ["desktop search", "Clear search", false, false],
    ["mobile search", "Clear search", true, false],
    ["desktop search", "Reset", true, true],
  ] as const)(
    "returns %s focus after %s (URL transition %s, facets %s)",
    async (layout, action, transition, facets) => {
      vi.useFakeTimers();
      const onAction = vi.fn<() => void>();
      render(
        <Harness
          kind="responsive"
          search
          facets={facets}
          transition={transition}
          delayPending
          onAction={onAction}
        />,
      );

      if (layout === "mobile search") {
        click("Open search");
      }

      const inputs = screen.getAllByRole("textbox", {
        name: "Search partners",
      });

      const searchInput = layout === "desktop search" ? inputs[0] : inputs[1];

      const target =
        layout === "mobile trigger"
          ? screen.getByRole("button", { name: "Open search" })
          : searchInput;

      assert.isDefined(target);

      vi.spyOn(target, "offsetWidth", "get").mockReturnValue(200);

      const controls = screen.getAllByRole("button", {
        name: action,
        exact: true,
      });

      const control =
        layout === "mobile search" ? controls.at(-1) : controls[0];

      assert.isDefined(control);
      control.focus();
      fireEvent.click(control);

      if (transition) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expectPendingControl(control, onAction);
        click("Finish");
      } else {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
      }

      expect(control.isConnected).toBe(false);
      expect(document.activeElement).toBe(target);
      expect(
        inputs.every(
          (input) => input instanceof HTMLInputElement && input.value === "",
        ),
      ).toBe(true);
    },
  );

  it.each(["Reset", "Clear search"])(
    "respects focus deliberately moved away from %s during a URL update",
    (action) => {
      render(<Harness kind="responsive" search facets={false} />);
      const control = screen.getByRole("button", { name: action, exact: true });
      control.focus();
      fireEvent.click(control);
      expect(document.activeElement).toBe(control);
      const other = screen.getByRole("button", { name: "Background load" });
      act(() => other.focus());
      click("Finish");
      expect(document.activeElement).toBe(other);
    },
  );

  it("omits the mobile filter drawer on a table without filter controls and keeps reset available", () => {
    render(<Harness kind="responsive" facets={false} />);
    expect(screen.queryByRole("button", { name: /^Filters/ })).toBeNull();
    click("Reset");
    expect(screen.queryByRole("button", { name: /^Filters/ })).toBeNull();
  });

  it("keeps only the pagination initiator focusable even when it reaches the page boundary", () => {
    const onAction = vi.fn<() => void>();
    render(<Harness onAction={onAction} />);
    const next = screen.getByRole("button", { name: "Go to next page" });
    next.focus();
    fireEvent.click(next);
    expect(document.activeElement).toBe(next);
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(next.getAttribute("aria-disabled")).toBe("true");

    for (const name of [
      "Go to first page",
      "Go to previous page",
      "Go to last page",
    ]) {
      expect(
        screen.getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
    }

    fireEvent.click(next);
    expect(onAction).toHaveBeenCalledOnce();
    click("Finish");
    expect(next.hasAttribute("disabled")).toBe(true);
    click("Unrelated URL transition");

    for (const button of within(screen.getByTestId("chrome")).getAllByRole(
      "button",
    )) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
  });

  it("does not retain a stale pagination initiator when a local table never becomes pending", async () => {
    vi.useFakeTimers();
    render(<Harness transition={false} />);
    click("Go to next page");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    click("Unrelated URL transition");

    for (const button of within(screen.getByTestId("chrome")).getAllByRole(
      "button",
    )) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
  });

  it("keeps the pagination initiator focusable when URL pending starts after the local click render", async () => {
    vi.useFakeTimers();
    render(<Harness delayPending />);
    const next = screen.getByRole("button", { name: "Go to next page" });
    next.focus();
    fireEvent.click(next);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.activeElement).toBe(next);
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(next.getAttribute("aria-disabled")).toBe("true");
  });

  it("does not consume delayed pagination pending focus after an unrelated transition finishes", async () => {
    vi.useFakeTimers();
    render(<Harness delayPending />);
    click("Unrelated URL transition");
    click("Finish");
    const next = screen.getByRole("button", { name: "Go to next page" });
    next.focus();
    fireEvent.click(next);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.activeElement).toBe(next);
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(next.getAttribute("aria-disabled")).toBe("true");
  });

  it.each(["standard", "responsive"] as const)(
    "keeps only an initiating %s reset while optimistic filters disappear",
    (kind) => {
      const onAction = vi.fn<() => void>();
      render(<Harness kind={kind} onAction={onAction} />);
      const label = kind === "standard" ? "Reset filters" : "Reset";
      const reset = screen.getByRole("button", { name: label, exact: true });
      reset.focus();
      fireEvent.click(reset);
      expect(reset.isConnected).toBe(true);
      expect(document.activeElement).toBe(reset);
      expect(reset.getAttribute("aria-disabled")).toBe("true");
      expect(reset.hasAttribute("disabled")).toBe(false);
      fireEvent.click(reset);
      expect(onAction).toHaveBeenCalledOnce();
      click("Finish");
      expect(
        screen.queryByRole("button", { name: label, exact: true }),
      ).toBeNull();
      click("Restore filters");
      click("Unrelated URL transition");
      expect(
        screen
          .getByRole("button", { name: label, exact: true })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it.each(["standard", "responsive"] as const)(
    "keeps an initiating %s reset mounted when URL pending starts after filters clear",
    async (kind) => {
      vi.useFakeTimers();
      render(<Harness kind={kind} delayPending />);
      const label = kind === "standard" ? "Reset filters" : "Reset";
      const reset = screen.getByRole("button", { name: label, exact: true });
      reset.focus();
      fireEvent.click(reset);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reset.isConnected).toBe(true);
      expect(document.activeElement).toBe(reset);
      expect(reset.hasAttribute("disabled")).toBe(false);
      expect(reset.getAttribute("aria-disabled")).toBe("true");
    },
  );

  it.each(["standard", "responsive"] as const)(
    "does not consume delayed %s reset focus after an unrelated transition finishes",
    async (kind) => {
      vi.useFakeTimers();
      render(<Harness kind={kind} delayPending />);
      click("Unrelated URL transition");
      click("Finish");
      const label = kind === "standard" ? "Reset filters" : "Reset";
      const reset = screen.getByRole("button", { name: label, exact: true });
      reset.focus();
      fireEvent.click(reset);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reset.isConnected).toBe(true);
      expect(document.activeElement).toBe(reset);
      expect(reset.hasAttribute("disabled")).toBe(false);
      expect(reset.getAttribute("aria-disabled")).toBe("true");
    },
  );

  it("keeps mobile Clear All native-disabled during another transition and preserves its own pending focus", async () => {
    render(<Harness kind="responsive" />);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const clear = await screen.findByRole("button", { name: "Clear All" });
    act(() => {
      screen
        .getByRole("button", { name: "Unrelated URL transition", hidden: true })
        .click();
    });
    expect(clear.hasAttribute("disabled")).toBe(true);
    act(() => {
      screen.getByRole("button", { name: "Finish", hidden: true }).click();
    });
    clear.focus();
    fireEvent.click(clear);
    expect(clear.hasAttribute("disabled")).toBe(false);
    expect(clear.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(clear);
    act(() => {
      screen.getByRole("button", { name: "Finish", hidden: true }).click();
    });
    expect(clear.hasAttribute("disabled")).toBe(true);
    act(() => {
      screen
        .getByRole("button", { name: "Unrelated URL transition", hidden: true })
        .click();
    });
    expect(clear.hasAttribute("disabled")).toBe(true);
  });

  it("preserves mobile Clear All focus when URL pending starts after filters clear", async () => {
    vi.useFakeTimers();
    render(<Harness kind="responsive" delayPending />);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const clear = screen.getByRole("button", { name: "Clear All" });
    clear.focus();
    fireEvent.click(clear);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.activeElement).toBe(clear);
    expect(clear.hasAttribute("disabled")).toBe(false);
    expect(clear.getAttribute("aria-disabled")).toBe("true");
  });

  it("does not consume delayed mobile Clear All focus after an unrelated transition finishes", async () => {
    vi.useFakeTimers();
    render(<Harness kind="responsive" delayPending />);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    click("Unrelated URL transition");
    click("Finish");
    const clear = screen.getByRole("button", { name: "Clear All" });
    clear.focus();
    fireEvent.click(clear);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.activeElement).toBe(clear);
    expect(clear.hasAttribute("disabled")).toBe(false);
    expect(clear.getAttribute("aria-disabled")).toBe("true");
  });

  it("preserves existing Refresh focus while loading and does not retain focus after a no-op refresh blurs", () => {
    const onAction = vi.fn<() => void>();
    const view = render(<Harness kind="responsive" onAction={onAction} />);
    click("Background load");
    const refresh = screen.getByRole("button", { name: "Refresh table" });
    expect(refresh.hasAttribute("disabled")).toBe(true);
    click("Finish");
    refresh.focus();
    fireEvent.click(refresh);
    expect(refresh.hasAttribute("disabled")).toBe(false);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(refresh);
    fireEvent.click(refresh);
    expect(onAction).toHaveBeenCalledOnce();
    click("Finish");
    view.rerender(
      <Harness kind="responsive" transition={false} onAction={onAction} />,
    );
    fireEvent.click(refresh);
    act(() => screen.getByRole("button", { name: "Background load" }).focus());
    click("Background load");
    expect(refresh.hasAttribute("disabled")).toBe(true);
  });

  it("preserves Refresh focus when the loading notification arrives on a later tick", async () => {
    vi.useFakeTimers();
    const onAction = vi.fn<() => void>();
    render(<Harness kind="responsive" delayedRefresh onAction={onAction} />);
    const refresh = screen.getByRole("button", { name: "Refresh table" });
    refresh.focus();
    fireEvent.click(refresh);
    expect(refresh.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(refresh.hasAttribute("disabled")).toBe(false);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(refresh);
    fireEvent.click(refresh);
    expect(onAction).toHaveBeenCalledOnce();
    act(() => screen.getByRole("button", { name: "Background load" }).focus());
    expect(refresh.hasAttribute("disabled")).toBe(true);
  });
});

test("names standard table search and retains pending protection while filtering", () => {
  const onAction = vi.fn<() => void>();
  render(<Harness kind="standard" search onAction={onAction} />);
  const search = screen.getByRole("textbox", { name: "Search partners" });
  fireEvent.change(search, { target: { value: "Ada 1" } });
  expect(onAction).toHaveBeenCalledOnce();
  assert.instanceOf(search, HTMLInputElement);
  expect(search.value).toBe("Ada 1");
  expect(search.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Finish" }));
  expect(search.hasAttribute("disabled")).toBe(false);
});
