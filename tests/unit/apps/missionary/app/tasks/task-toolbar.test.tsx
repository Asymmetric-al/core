// @vitest-environment jsdom

import { serveWorkspace } from "../../layout-shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";

// jsdom has no matchMedia; the page picks its first view from screen width.
const media = vi.hoisted(() => ({ phone: false }));

const reads = vi.fn();
const writes = vi.fn();

const task: Task = {
  id: "task-toolbar-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: media.phone && query.includes("max-width"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  serveWorkspace("missionary-1", (path, init) => {
    if (path === "/api/missionary/tasks?" && init.method === "GET") {
      reads();

      return Response.json({ tasks: [task] });
    }

    writes(path, init);
    throw new Error(`Unexpected request ${init.method} ${path}`);
  });
});

afterEach(cleanup);

test("names the actual task page's icon-only view and refresh controls", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  expect(
    screen.getByRole("button", { name: "Board view", exact: true }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "List view", exact: true }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Refresh tasks", exact: true }),
  ).toBeTruthy();
});

test("exposes the selected view while switching the actual task page content", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  const board = screen.getByRole("button", {
    name: "Board view",
    pressed: true,
  });

  const list = screen.getByRole("button", {
    name: "List view",
    pressed: false,
  });

  expect(screen.getByRole("heading", { name: "To do 1" })).toBeTruthy();

  fireEvent.click(list);
  expect(list.getAttribute("aria-pressed")).toBe("true");
  expect(board.getAttribute("aria-pressed")).toBe("false");
  await expect(
    screen.findByRole("checkbox", { name: "Mark Call partner complete" }),
  ).resolves.toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "To do 1" })).toBeNull(),
  );

  fireEvent.click(board);
  expect(board.getAttribute("aria-pressed")).toBe("true");
  expect(list.getAttribute("aria-pressed")).toBe("false");
  await expect(
    screen.findByRole("heading", { name: "To do 1" }),
  ).resolves.toBeTruthy();
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Call partner complete" }),
    ).toBeNull(),
  );
});

test("offers the two views as one named group with a single tab stop and arrow keys", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  const group = screen.getByRole("group", { name: "Task view" });
  const views = within(group).getAllByRole("button");
  expect(views.map((view) => view.getAttribute("aria-label"))).toEqual([
    "Board view",
    "List view",
  ]);
  const [board, list] = views;
  assert.isDefined(board);
  assert.isDefined(list);
  expect(views.filter((view) => view.tabIndex === 0)).toEqual([board]);

  act(() => board.focus());
  fireEvent.keyDown(board, { key: "ArrowRight" });
  await waitFor(() => expect(document.activeElement).toBe(list));
  expect(views.filter((view) => view.tabIndex === 0)).toEqual([list]);
  // Moving focus does not switch the view; Enter, Space or a click does.
  expect(board.getAttribute("aria-pressed")).toBe("true");

  fireEvent.keyDown(list, { key: "ArrowLeft" });
  await waitFor(() => expect(document.activeElement).toBe(board));
  expect(views.filter((view) => view.tabIndex === 0)).toEqual([board]);
});

test("keeps the current view selected when its own control is activated again", async () => {
  await act(async () => {
    render(<TasksPage />);
  });
  const board = screen.getByRole("button", { name: "Board view" });
  const list = screen.getByRole("button", { name: "List view" });

  fireEvent.click(board);
  expect(board.getAttribute("aria-pressed")).toBe("true");
  expect(list.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("heading", { name: "To do 1" })).toBeTruthy();

  fireEvent.click(list);
  fireEvent.click(list);
  expect(list.getAttribute("aria-pressed")).toBe("true");
  expect(board.getAttribute("aria-pressed")).toBe("false");
  await expect(
    screen.findByRole("checkbox", { name: "Mark Call partner complete" }),
  ).resolves.toBeTruthy();
});

test("keeps the named refresh control connected to the existing task refresh", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh tasks", exact: true }),
    );
  });

  expect(reads).toHaveBeenCalledTimes(2);
  expect(writes).not.toHaveBeenCalled();
});

/** The value shown under a summary figure's label. */
function figure(label: string) {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling
    ?.textContent;
}

// One control filters the list. The summary figures report counts; the tabs
// filter, and use the same words as the figures.
test("filters with the tabs only, while the summary figures just report", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  expect(figure("Open")).toBe("1");
  expect(figure("Done")).toBe("0");
  expect(
    screen.queryByRole("button", { name: /^\d+ (Open|Done)$/ }),
  ).toBeNull();
  expect(
    screen.getByText("Open", { selector: "dt" }).closest("button"),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  const tabs = screen.getByRole("tablist");
  expect(
    within(tabs)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["Open", "Overdue", "Today", "Done", "All"]);
  // Short names keep all five tabs within a 320px phone.
  expect(
    within(tabs).getByRole("tab", { name: "Open", selected: true }),
  ).toBeTruthy();

  fireEvent.click(within(tabs).getByRole("tab", { name: "Done" }));
  expect(
    within(tabs).getByRole("tab", { name: "Done", selected: true }),
  ).toBeTruthy();
  await expect(
    screen.findByRole("heading", { name: "No completed tasks" }),
  ).resolves.toBeTruthy();
});

test("uses the same page header as the other missionary pages", async () => {
  const { container } = await act(async () => render(<TasksPage />));

  expect(screen.getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
  expect(container.querySelector('[data-slot="page-shell-header"]')).toBeNull();
});

test("leaves no empty filter row when nothing is filtered", async () => {
  await act(async () => {
    render(<TasksPage />);
  });

  expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  const search = screen.getByRole("textbox", { name: "Search" });
  const bar = search.closest('[tabindex="-1"]');
  expect(bar?.children).toHaveLength(1);
});

test("opens on the list on phones, where the board would scroll sideways", async () => {
  media.phone = true;
  await act(async () => {
    render(<TasksPage />);
  });
  expect(
    screen
      .getByRole("button", { name: "List view", exact: true })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  media.phone = false;
});
