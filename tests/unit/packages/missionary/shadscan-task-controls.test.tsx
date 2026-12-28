// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TaskDetailsSheet } from "../../../../packages/missionary/components/tasks/task-details-sheet";
import { EmptyState } from "../../../../packages/missionary/components/tasks/task-empty-state";
import { TaskErrorState } from "../../../../packages/missionary/components/tasks/task-error-state";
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

test.each([
  ["all", "No tasks yet"],
  ["my_tasks", "No active tasks"],
  ["due_today", "No tasks due today"],
  ["overdue", "No overdue tasks"],
  ["upcoming", "No upcoming tasks"],
  ["completed", "No completed tasks"],
  ["other", "No tasks in this view"],
] as const)(
  "describes an empty %s view without claiming success",
  (filter, name) => {
    render(<EmptyState filter={filter} onCreateTask={vi.fn<() => void>()} />);
    expect(screen.getByRole("heading", { name })).toBeTruthy();
    expect(screen.queryByText(/all clear|great job/i)).toBeNull();
  },
);

test("gives active filters precedence and keeps both empty-state actions", () => {
  const onClearFilters = vi.fn<() => void>();
  const onCreateTask = vi.fn<() => void>();
  render(
    <EmptyState
      filter="completed"
      hasFilters
      onClearFilters={onClearFilters}
      onCreateTask={onCreateTask}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "No matching tasks" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  fireEvent.click(screen.getByRole("button", { name: "New Task" }));
  expect(onClearFilters).toHaveBeenCalledOnce();
  expect(onCreateTask).toHaveBeenCalledOnce();
});

test("keeps the supplied task error and retries on request", () => {
  const onRetry = vi.fn<() => void>();
  render(<TaskErrorState message="Tasks unavailable" onRetry={onRetry} />);
  expect(screen.getByText("Tasks unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
});

test("names task details by title, keeps the ID out of the header and offers one Close", () => {
  const detail = {
    ...task,
    id: "fb134c75-9713-4bbd-8ecb-4618420e317a",
    donor: { id: "partner-1", name: "Anna Smith", email: "anna@example.org" },
    created_at: null,
    updated_at: null,
  };

  const onOpenChange = vi.fn<(open: boolean) => void>();
  const onEdit = vi.fn<(value: Task) => void>();
  render(
    <TaskDetailsSheet
      task={detail}
      open
      onOpenChange={onOpenChange}
      onStatusChange={vi.fn<() => void>()}
      onEdit={onEdit}
      onDelete={vi.fn<() => void>()}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "Follow up" });
  expect(dialog.textContent).toContain("Call");
  expect(dialog.textContent).not.toContain("fb134c75");
  expect(dialog.textContent).toContain("Anna Smith");
  expect(dialog.textContent).toContain("anna@example.org");
  expect(screen.queryByRole("link")).toBeNull();
  expect(dialog.textContent).toContain("Not recorded");
  expect(dialog.textContent).not.toContain("Updated");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(onEdit).toHaveBeenCalledWith(detail);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onOpenChange).toHaveBeenCalledOnce();
  expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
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
