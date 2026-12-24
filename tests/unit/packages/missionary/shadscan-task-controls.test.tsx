// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TaskDetailsSheet } from "../../../../packages/missionary/components/tasks/task-details-sheet";
import { TaskViewTabs } from "../../../../packages/missionary/components/tasks/task-view-tabs";
import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import { TaskKanbanBoard } from "../../../../packages/missionary/components/task-kanban-board";
import type { Task } from "../../../../packages/missionary/types";

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === "GET /api/auth/session?profile=1") {
      return Response.json({ user: null }, { status: 401 });
    }

    unexpected.push(request);
    throw new Error(request);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

const task: Task = {
  id: "task-1",
  title: "Follow up",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
};

test("names the task details Sheet through its extracted header", () => {
  render(
    <TaskDetailsSheet
      task={task}
      open
      onOpenChange={vi.fn<() => void>()}
      onStatusChange={vi.fn<() => void>()}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );
  expect(screen.getByRole("dialog", { name: "Follow up" })).toBeTruthy();
});

test("names the priority selector through SelectControlLabel", () => {
  render(<TaskDialog task={task} open onOpenChange={vi.fn<() => void>()} />);
  expect(screen.getByRole("combobox", { name: "Priority" })).toBeTruthy();
});

test("clears the due date through a named keyboard control and returns focus to its picker", () => {
  render(
    <TaskDialog
      task={{ ...task, due_date: "2026-04-01T10:00:00.000Z" }}
      open
      onOpenChange={vi.fn<() => void>()}
    />,
  );
  const clearDueDate = screen.getByRole("button", { name: "Clear due date" });
  clearDueDate.focus();
  fireEvent.click(clearDueDate);

  const dueDate = screen.getByRole("button", { name: "Due date Select date" });
  expect(document.activeElement).toBe(dueDate);
  expect(screen.queryByRole("button", { name: "Clear due date" })).toBeNull();
});

test("offers task view filters directly without requiring a mobile site-navigation panel", () => {
  const onViewChange = vi.fn<() => void>();
  render(<TaskViewTabs currentView="all" onViewChange={onViewChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Due Today" }));
  expect(onViewChange).toHaveBeenCalledWith("due_today");
});

test("names kanban creation and editing controls independently of their icons", async () => {
  const onEditTask = vi.fn<() => void>();
  render(
    <TaskKanbanBoard
      tasks={[task]}
      onEditTask={onEditTask}
      onMoveTask={vi.fn().mockResolvedValue(true)}
      onCompleteTask={vi.fn()}
      onDeleteTask={vi.fn<() => void>()}
      onCreateTask={vi.fn<() => void>()}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Add task to To do" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Move Follow up" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Follow up" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit task" }));
  expect(onEditTask).toHaveBeenCalledWith(task);
});

test.each([
  ["not_started", "Mark done", "Mark done: Follow up"],
  ["completed", "Reopen", "Reopen: Follow up"],
] as const)(
  "keeps the visible %s complete control text at the start of its task name",
  (status, visible, name) => {
    const onCompleteTask = vi.fn();
    render(
      <TaskKanbanBoard
        tasks={[{ ...task, status }]}
        onEditTask={vi.fn<() => void>()}
        onMoveTask={vi.fn().mockResolvedValue(true)}
        onCompleteTask={onCompleteTask}
        onDeleteTask={vi.fn<() => void>()}
        onCreateTask={vi.fn<() => void>()}
      />,
    );
    // WCAG 2.5.3: speech users say the words they see.
    const control = screen.getByRole("button", { name });
    expect(control.textContent).toBe(visible);
    fireEvent.click(control);
    expect(onCompleteTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "task-1" }),
    );
  },
);
