// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useTasks } from "@asym/lib/hooks";
import { renderLoaded, renderWithQueries } from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import TasksPage, {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";
import type { TaskAnswer } from "./task-requests";

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: "task-1",
    title: "Call partner",
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: 1,
    is_auto_generated: false,
    created_at: "2026-10-04T00:00:00Z",
    updated_at: "2026-10-04T00:00:00Z",
    ...overrides,
  };
}

type TaskState = { tasks: Task[]; error: string | null };

const state: TaskState = {
  tasks: [],
  error: null,
};

async function showPage() {
  serveTasks(() =>
    state.error
      ? Response.json({ error: state.error }, { status: 500 })
      : taskList(state.tasks),
  );
  await renderLoaded(<TasksPage />);
}

/** Opens the list and picks one of its filter tabs. */
function showListTab(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name }),
  );
}

// jsdom has no matchMedia; the page picks its first view from screen width.
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  state.tasks = [makeTask({})];
  state.error = null;
});

afterEach(cleanup);

test.each(["List view", "Board view"])(
  "recovers an unmatched search in %s without reporting that work is complete",
  async (view) => {
    state.tasks = [
      makeTask({}),
      makeTask({ id: "task-2", title: "Send thank-you", status: "completed" }),
    ];
    await showPage();
    fireEvent.click(screen.getByRole("button", { name: view }));

    if (view === "List view") {
      fireEvent.click(screen.getByRole("tab", { name: "Done" }));
    }

    const search =
      screen.getByPlaceholderText<HTMLInputElement>("Search tasks…");

    fireEvent.change(search, { target: { value: "unmatched search" } });
    await expect(
      screen.findByRole("heading", { name: "No matching tasks" }),
    ).resolves.toBeTruthy();

    const reset = screen.getByRole("button", {
      name: "Clear search and filters",
    });

    reset.focus();
    fireEvent.click(reset);
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(search.value).toBe("");
    await expect(screen.findByText("Send thank-you")).resolves.toBeTruthy();

    expect(screen.queryByRole("tab", { name: "Done", selected: true })).toBe(
      view === "List view" ? screen.getByRole("tab", { name: "Done" }) : null,
    );
  },
);

test("Reset filters clears the search and returns the task list to Open", async () => {
  state.tasks = [
    makeTask({}),
    makeTask({ id: "task-2", title: "Send thank-you", status: "completed" }),
  ];
  await showPage();
  showListTab("All");
  const search = screen.getByPlaceholderText<HTMLInputElement>("Search tasks…");
  fireEvent.change(search, { target: { value: "Send" } });
  await expect(screen.findByText("Send thank-you")).resolves.toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Call partner")).toBeNull());

  const reset = screen.getByRole("button", { name: "Reset filters" });
  reset.focus();
  fireEvent.click(reset);
  await waitFor(() => expect(document.activeElement).toBe(search));
  expect(search.value).toBe("");
  expect(
    screen.getByRole("tab", { name: "Open", selected: true }),
  ).toBeTruthy();
  await expect(screen.findByText("Call partner")).resolves.toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Send thank-you")).toBeNull());
});

test("keeps the board rendering when a task has a status it has no column for", async () => {
  serveTasks(() => taskList(state.tasks));

  const legacy: Task = {
    ...makeTask({ id: "task-2", title: "Legacy" }),
    // @ts-expect-error AL-2728: A legacy pending row has no board column in the current TaskStatus union.
    status: "pending",
  };

  function PageWithLegacyRow() {
    const page = useTasksPageView();
    const source = useTasks({ query: page.query });

    return (
      <TasksPageView
        source={{ ...source, tasks: [...source.tasks, legacy] }}
        page={page}
      />
    );
  }

  renderWithQueries(<PageWithLegacyRow />);
  await expect(
    screen.findByRole("heading", { name: "To do 1" }),
  ).resolves.toBeTruthy();
});

// The summary figures only report; the board keeps its columns and no
// figure pretends to be a filter.
test("shows the summary as plain figures on the board", async () => {
  state.tasks = [
    makeTask({ due_date: "2020-01-01" }),
    makeTask({
      id: "today",
      title: "Visit",
      due_date: new Date().toISOString(),
    }),
  ];
  await showPage();
  expect(
    screen.getByRole("button", { name: "Board view", pressed: true }),
  ).toBeTruthy();

  for (const label of ["Open", "Done", "Overdue", "Due today"]) {
    const term = screen.getByText(label, { selector: "dt" });
    expect(term.closest("button")).toBeNull();
  }

  expect(screen.queryByRole("button", { name: /^\d/ })).toBeNull();
});

// Cancelled tasks are read as deferred (the task model has no cancelled
// status), so the note names both.
test("tells the user about deferred tasks the board does not show", async () => {
  state.tasks = [
    makeTask({}),
    makeTask({
      id: "task-3",
      title: "Paused visit",
      status: "deferred",
      due_date: "2026-02-10T12:00:00",
    }),
  ];
  await showPage();
  await expect(
    screen.findByText("1 deferred task isn’t shown on the board."),
  ).resolves.toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Show in list" }));

  // The note leaves with the board, so focus moves to the selected view.
  const listView = screen.getByRole("button", {
    name: "List view",
    pressed: true,
  });

  await waitFor(() => expect(document.activeElement).toBe(listView));
  expect(screen.getByText("Deferred only")).toBeTruthy();
  await expect(
    screen.findByRole("checkbox", { name: "Mark Paused visit complete" }),
  ).resolves.toBeTruthy();
  expect(
    screen.queryByRole("checkbox", { name: "Mark Call partner complete" }),
  ).toBeNull();
  // Deferred work is left out of the overdue count, so its row does not
  // carry an Overdue badge either (the Overdue filter tab aside).
  expect(
    screen.queryByText(/^Overdue/, { selector: ":not(dt, [role='tab'])" }),
  ).toBeNull();
  expect(
    screen.getByText("Overdue", { selector: "dt" }).nextElementSibling
      ?.textContent,
  ).toBe("0");
});

test("does not show zero task counts while the first load is in progress", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();
  const read = vi.fn(() => pending.promise);
  serveTasks(read);
  renderWithQueries(<TasksPage />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());

  for (const label of ["Open", "Done", "Overdue", "Due today"]) {
    const term = screen.getByText(label, { selector: "dt" });
    expect(term.closest("dl")?.getAttribute("aria-busy")).toBe("true");
    expect(term.nextElementSibling?.textContent).toBe("");
  }

  await act(async () => pending.resolve(taskList([])));
});

// The Due Today count leaves out deferred tasks; the Due today tab must too.
test("shows a Due today list that matches the summary count", async () => {
  const today = new Date();
  const dueToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}T12:00:00`;
  state.tasks = [
    makeTask({ title: "Call today", due_date: dueToday }),
    makeTask({
      id: "task-4",
      title: "Deferred today",
      status: "deferred",
      due_date: dueToday,
    }),
  ];
  await showPage();
  expect(
    screen.getByText("Due today", { selector: "dt" }).nextElementSibling
      ?.textContent,
  ).toBe("1");
  showListTab("Today");
  await expect(
    screen.findByRole("checkbox", { name: "Mark Call today complete" }),
  ).resolves.toBeTruthy();
  expect(
    screen.queryByRole("checkbox", { name: "Mark Deferred today complete" }),
  ).toBeNull();
});

test("does not show zero task counts when tasks failed to load", async () => {
  state.tasks = [];
  state.error = "Could not load tasks.";
  await showPage();
  expect(screen.getByRole("alert")).toBeTruthy();

  for (const label of ["Open", "Done", "Overdue", "Due today"]) {
    const term = screen.getByText(label, { selector: "dt" });
    await waitFor(
      () => expect(term.nextElementSibling?.textContent).toBe("—Not available"),
      { timeout: 4000 },
    );
  }
});

// The board's deferred note sits above the columns so it is seen without
// scrolling past every card.
test("shows the deferred note before the board columns", async () => {
  state.tasks = [
    makeTask({}),
    makeTask({ id: "task-3", title: "Paused visit", status: "deferred" }),
  ];
  await showPage();
  const note = screen.getByText("1 deferred task isn’t shown on the board.");
  const column = screen.getByRole("heading", { name: "To do 1" });
  expect(
    note.compareDocumentPosition(column) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

// Overdue has its own tab, so it is not named a second time as a chip, and
// Clear all is not offered for a tab choice.
test("filters overdue work from its tab without a duplicate chip", async () => {
  state.tasks = [
    makeTask({ title: "Late call", due_date: "2026-02-10" }),
    makeTask({ id: "task-5", title: "Someday call" }),
  ];
  await showPage();
  showListTab("Overdue");

  await expect(
    screen.findByRole("checkbox", { name: "Mark Late call complete" }),
  ).resolves.toBeTruthy();
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Someday call complete" }),
    ).toBeNull(),
  );
  expect(screen.queryByText("Overdue only")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();

  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name: "Open" }),
  );
  await expect(
    screen.findByRole("checkbox", { name: "Mark Someday call complete" }),
  ).resolves.toBeTruthy();
});

// The partner chip links to the partner; its name is the partner's name, not
// initials glued to it.
test("names the partner chip in list rows by the partner's name", async () => {
  state.tasks = [
    makeTask({
      donor_id: "donor-1",
      donor: {
        id: "donor-1",
        name: "Avery Lopez",
        email: null,
        avatar_url: null,
      },
    }),
  ];
  await showPage();
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  const link = await screen.findByRole("link", { name: "Avery Lopez" });
  expect(link.getAttribute("href")).toBe("/donors?partner=donor-1");
});
