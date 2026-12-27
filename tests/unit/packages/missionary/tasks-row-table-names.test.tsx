// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { TaskRow } from "../../../../packages/missionary/components/tasks/task-row";
import { TaskTable } from "../../../../packages/missionary/components/tasks/task-table";

import type { Task } from "../../../../packages/missionary/types";

afterEach(cleanup);

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: "task-1",
    title: "Call Anna",
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: 1,
    is_auto_generated: false,
    created_at: "2026-10-03T00:00:00Z",
    updated_at: "2026-10-03T00:00:00Z",
    ...overrides,
  };
}

const anna = makeTask({});

const ben = makeTask({
  id: "task-2",
  title: "Email Ben",
  task_type: "email",
  status: "completed",
});

test("names each task card's actions menu for its own task", async () => {
  const onComplete = vi.fn<(id: Task["id"]) => void>();
  render(
    <>
      {[anna, ben].map((task, index) => (
        <TaskRow
          key={task.id}
          task={task}
          index={index}
          onComplete={() => onComplete(task.id)}
          onEdit={vi.fn<() => void>()}
          onDelete={vi.fn<() => void>()}
        />
      ))}
    </>,
  );

  const annaActions = screen.getByRole("button", {
    name: "Actions for Call Anna",
  });

  const benActions = screen.getByRole("button", {
    name: "Actions for Email Ben",
  });

  expect(annaActions).not.toBe(benActions);
  expect(screen.queryByRole("button", { name: "Task actions" })).toBeNull();

  fireEvent.click(benActions);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Reopen Task" }));
  expect(onComplete.mock.calls).toEqual([["task-2"]]);
});

test("keeps the completed card's partner link and task details", () => {
  render(
    <TaskRow
      task={{
        ...ben,
        donor: { id: "donor 1", name: "Ben Young" },
        description: "Send the meeting notes",
        priority: "high",
      }}
      index={0}
      onComplete={vi.fn<() => void>()}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );
  const link = screen.getByRole("link", { name: /Ben Young/ });
  expect(link.getAttribute("href")).toBe("/donors?partner=donor%201");
  expect(screen.getByText("Send the meeting notes")).toBeTruthy();
  expect(screen.getByText("High Priority")).toBeTruthy();
});

test.each(["completed", "deferred"] as const)(
  "does not show overdue urgency for a %s task",
  (status) => {
    const task = makeTask({ status, due_date: "2020-01-02T12:00:00Z" });

    const actions = {
      onComplete: vi.fn<() => void>(),
      onEdit: vi.fn<() => void>(),
      onDelete: vi.fn<() => void>(),
    };

    const { rerender } = render(<TaskRow task={task} index={0} {...actions} />);
    expect(screen.queryByText("Overdue")).toBeNull();

    rerender(
      <TaskRow
        task={{ ...task, status: "in_progress" }}
        index={0}
        {...actions}
      />,
    );
    expect(screen.getByText("Overdue")).toBeTruthy();
  },
);

test("gives a task card's completion checkbox one name in both states", () => {
  const onComplete = vi.fn<(id: Task["id"]) => void>();
  render(
    <>
      {[anna, ben].map((task, index) => (
        <TaskRow
          key={task.id}
          task={task}
          index={index}
          onComplete={() => onComplete(task.id)}
          onEdit={vi.fn<() => void>()}
          onDelete={vi.fn<() => void>()}
        />
      ))}
    </>,
  );

  const open = screen.getByRole("checkbox", {
    name: "Mark Call Anna complete",
  });

  const done = screen.getByRole("checkbox", {
    name: "Mark Email Ben complete",
  });

  expect(open.getAttribute("aria-checked")).toBe("false");
  expect(done.getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("checkbox", { name: /^Complete / })).toBeNull();

  fireEvent.click(done);
  expect(onComplete).toHaveBeenCalledWith("task-2");
});

test("names each table row's actions menu for its own task", async () => {
  const onEdit = vi.fn<() => void>();
  render(
    <TaskTable
      tasks={[anna, ben]}
      selectedTaskIds={[]}
      onToggleSelection={vi.fn<() => void>()}
      onSelectAll={vi.fn<() => void>()}
      onTaskClick={vi.fn<() => void>()}
      onStatusChange={vi.fn<() => void>()}
      onEdit={onEdit}
      onDelete={vi.fn<() => void>()}
    />,
  );

  const annaActions = screen.getByRole("button", {
    name: "Actions for Call Anna",
  });

  const benActions = screen.getByRole("button", {
    name: "Actions for Email Ben",
  });

  expect(annaActions).not.toBe(benActions);
  expect(screen.queryByRole("button", { name: "Open actions" })).toBeNull();

  fireEvent.click(benActions);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  expect(onEdit).toHaveBeenCalledWith(ben);
});
