// @vitest-environment jsdom

import { serveWorkspace } from "../../layout-shell";
import { answerTaskRead, renderLoaded } from "../../task-server";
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

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task, TaskStatus } from "@asym/lib/hooks/use-tasks";

// jsdom has no matchMedia; the page picks its first view from screen width.

const tasks = vi.hoisted(() => ({
  data: new Array<Task>(),

  completeTask: vi.fn<(id: string) => Promise<boolean>>(),
  reopenTask: vi.fn<(id: string) => Promise<boolean>>(),
}));

function makeTask(id: string, title: string, sortKey: number): Task {
  return {
    id,
    title,
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: sortKey,
    row_version: 1,
    is_auto_generated: false,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
  };
}

const anna = makeTask("task-anna", "Call Anna", 1);
const ben = makeTask("task-ben", "Email Ben", 2);
const cara = makeTask("task-cara", "Thank Cara", 3);

// The hook flips the status only after the PATCH resolves; the test resolves
// it by hand so the update lands after the click, as it does in the app.
let finishStatusChange: (saved: boolean) => void = () => {};

function holdStatusChange(status: TaskStatus) {
  return (id: string) =>
    new Promise<boolean>((resolve) => {
      finishStatusChange = (saved) => {
        if (saved) {
          tasks.data = tasks.data.map((task) =>
            task.id === id ? { ...task, status } : task,
          );
        }

        resolve(saved);
      };
    });
}

async function settle(
  view: Awaited<ReturnType<typeof renderLoaded>>,
  saved = true,
) {
  await act(async () => finishStatusChange(saved));
  view.rerender(<TasksPage />);
}

async function saveStatus(change: Promise<boolean>) {
  return (await change)
    ? Response.json({ ok: true })
    : Response.json({ error: "Save failed" }, { status: 500 });
}

function showList() {
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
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
  tasks.data = [anna, ben, cara];
  serveWorkspace("missionary-1", (path, init) => {
    const read = answerTaskRead(path, init.method, tasks.data);

    if (read) {
      return read;
    }

    const found = tasks.data.find(
      (task) => path === `/api/missionary/tasks/${task.id}`,
    );

    if (!found || init.method !== "PATCH") {
      throw new Error(`Unexpected request ${init.method} ${path}`);
    }

    if (
      init.body === JSON.stringify({ status: "completed", expectedVersion: 1 })
    ) {
      return saveStatus(tasks.completeTask(found.id));
    }

    if (
      init.body ===
      JSON.stringify({ status: "not_started", expectedVersion: 1 })
    ) {
      return saveStatus(tasks.reopenTask(found.id));
    }

    throw new Error("Unexpected task status");
  });
  tasks.completeTask
    .mockReset()
    .mockImplementation(holdStatusChange("completed"));
  tasks.reopenTask
    .mockReset()
    .mockImplementation(holdStatusChange("not_started"));
});

afterEach(cleanup);

test("moves focus to the next row's checkbox when a completed task leaves the list", async () => {
  const view = await renderLoaded(<TasksPage />);
  showList();

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);
  expect(tasks.completeTask).toHaveBeenCalledWith(anna.id);

  await settle(view);

  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Call Anna complete" }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("checkbox", { name: "Mark Email Ben complete" }),
  );
});

test("moves focus to the previous row when the last row is completed", async () => {
  const view = await renderLoaded(<TasksPage />);
  showList();

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Thank Cara complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);

  await settle(view);

  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Mark Email Ben complete" }),
    ),
  );
});

test("moves focus to Add task when the only row is completed", async () => {
  tasks.data = [anna];
  const view = await renderLoaded(<TasksPage />);
  showList();

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);

  await settle(view);

  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
  await expect(screen.findByText("All caught up")).resolves.toBeTruthy();
});

test("moves focus to the next row's actions after Mark Complete in the row menu", async () => {
  const view = await renderLoaded(<TasksPage />);
  showList();

  const trigger = await screen.findByRole("button", {
    name: "Actions for Email Ben",
  });

  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Mark Complete" }),
  );
  expect(tasks.completeTask).toHaveBeenCalledWith(ben.id);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  await settle(view);

  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Actions for Email Ben" }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Actions for Thank Cara" }),
  );
});

async function markBenCompleteFromMenuWithFocusOn(
  focusTarget: (parts: {
    trigger: HTMLElement;
    menu: HTMLElement;
  }) => HTMLElement,
) {
  const trigger = await screen.findByRole("button", {
    name: "Actions for Email Ben",
  });

  trigger.focus();
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu");

  const markComplete = within(menu).getByRole("menuitem", {
    name: "Mark Complete",
  });

  const focused = focusTarget({ trigger, menu });
  focused.focus();
  expect(document.activeElement).toBe(focused);
  fireEvent.click(markComplete);
  expect(tasks.completeTask).toHaveBeenCalledWith(ben.id);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
}

test.each([
  ["the trigger", ({ trigger }: { trigger: HTMLElement }) => trigger],
  ["the menu", ({ menu }: { menu: HTMLElement }) => menu],
])(
  "moves focus to the next row's actions after Mark Complete in the row menu while focus is on %s",
  async (_where, focusTarget) => {
    const view = await renderLoaded(<TasksPage />);
    showList();
    await markBenCompleteFromMenuWithFocusOn(focusTarget);

    await settle(view);

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Actions for Email Ben" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Thank Cara" }),
    );
  },
);

test("moves focus to the next done task when a task is reopened from Done", async () => {
  tasks.data = [
    { ...anna, status: "completed" },
    { ...ben, status: "completed" },
    cara,
  ];
  const view = await renderLoaded(<TasksPage />);
  showList();
  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name: "Done" }),
  );

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Thank Cara complete" }),
    ).toBeNull(),
  );
  checkbox.focus();
  fireEvent.click(checkbox);
  expect(tasks.reopenTask).toHaveBeenCalledWith(anna.id);

  await settle(view);

  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Mark Email Ben complete" }),
    ),
  );
});

test("keeps focus on the completed task when it stays in the All list", async () => {
  const view = await renderLoaded(<TasksPage />);
  showList();
  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name: "All" }),
  );

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);

  await settle(view);

  await waitFor(() =>
    expect(
      screen
        .getByRole("checkbox", { name: "Mark Call Anna complete" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("checkbox", { name: "Mark Call Anna complete" }),
  );
});

test("leaves focus on another control in a row that stays in the All list", async () => {
  tasks.data = [{ ...anna, status: "completed" }, ben, cara];
  const view = await renderLoaded(<TasksPage />);
  showList();
  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name: "All" }),
  );

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);
  expect(tasks.reopenTask).toHaveBeenCalledWith(anna.id);
  // The user tabs on before the PATCH resolves; the reopened row sorts first
  // and React moves the other rows, so this trigger keeps focus.
  const trigger = screen.getByRole("button", { name: "Actions for Call Anna" });
  trigger.focus();

  await settle(view);

  await waitFor(() =>
    expect(
      screen
        .getByRole("checkbox", { name: "Mark Call Anna complete" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(document.activeElement).toBe(trigger);
});

test("leaves focus alone when the change fails and on later unrelated updates", async () => {
  const view = await renderLoaded(<TasksPage />);
  showList();

  const checkbox = await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  checkbox.focus();
  fireEvent.click(checkbox);

  await settle(view, false);
  expect(document.activeElement).toBe(checkbox);

  // A later refresh that removes the row must not reuse the failed attempt.
  const search = screen.getByRole("textbox", { name: "Search" });
  search.focus();
  tasks.data = [ben, cara];
  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Call Anna complete" }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(search);
});
