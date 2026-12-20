// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useTasks } from "@asym/lib/hooks";
import { TasksPageView } from "../../../../../../apps/missionary/app/tasks/page-client";
import { TaskKanbanBoard } from "../../../../../../packages/missionary/components/task-kanban-board";
import { serveTasks, taskList } from "./task-requests";
import type { Task } from "@asym/lib/hooks/use-tasks";

const hooks = {
  tasks: new Array<Task>(),
  moveTask: vi.fn<ReturnType<typeof useTasks>["moveTask"]>(),
};

const moves: Promise<void>[] = [];
const renderedRows: Task[][] = [];
const sourceRows = React.createRef<Task[]>();
const board = vi.hoisted(() => ({ result: null as boolean | null }));

function MoveBoard(props: React.ComponentProps<typeof TaskKanbanBoard>) {
  const { tasks, onMoveTask } = props;

  async function move() {
    renderedRows.push(tasks);
    board.result = await onMoveTask("a", "not_started", 1);
  }

  return (
    <div>
      <TaskKanbanBoard {...props} />
      <output aria-label="Shown task IDs">
        {tasks.map((task) => task.id).join(",")}
      </output>
      <button
        type="button"
        onClick={() => {
          moves.push(move());
        }}
      >
        Move A after C
      </button>
    </div>
  );
}

function TasksPage() {
  const source = useTasks();
  React.useImperativeHandle(sourceRows, () => source.tasks, [source.tasks]);

  return (
    <TasksPageView
      source={{ ...source, moveTask: hooks.moveTask }}
      board={MoveBoard}
    />
  );
}

beforeEach(() => {
  const base: Task = {
    id: "a",
    title: "Shown Alpha",
    task_type: "call",
    status: "not_started",
    priority: "high",
    sort_key: 100,
    is_auto_generated: false,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
  };

  hooks.tasks = [
    base,
    {
      ...base,
      id: "b",
      title: "Hidden Beta",
      task_type: "email",
      priority: "low",
      sort_key: 200,
    },
    { ...base, id: "c", title: "Shown Gamma", sort_key: 300 },
  ];
  serveTasks(() => taskList(hooks.tasks));
  renderedRows.length = 0;
  hooks.moveTask.mockReset();
  board.result = null;
});

afterEach(cleanup);

test.each([
  ["type", true],
  ["type", false],
  ["priority", true],
  ["priority", false],
  ["search", true],
  ["search", false],
] as const)(
  "maps the actual page's %s-filtered board index before persistence and preserves result %s",
  async (filter, success) => {
    hooks.moveTask.mockResolvedValue(success);
    await act(async () => {
      render(<TasksPage />);
    });
    expect(
      screen.getByRole("status", { name: "Shown task IDs" }).textContent,
    ).toBe("a,b,c");

    if (filter === "search") {
      fireEvent.change(screen.getByRole("textbox", { name: "Search" }), {
        target: { value: "shown" },
      });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Refine" }));
      fireEvent.click(
        await screen.findByRole("menuitemradio", {
          name: filter === "type" ? "Call" : "High",
          exact: true,
        }),
      );
    }

    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Shown task IDs" }).textContent,
      ).toBe("a,c"),
    );

    if (filter !== "search") {
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    }

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const allTasks = sourceRows.current;
    fireEvent.click(screen.getByRole("button", { name: "Move A after C" }));

    await Promise.all(moves.splice(0));
    await waitFor(() => expect(board.result).toBe(success));
    expect(hooks.moveTask.mock.calls).toEqual([["a", "not_started", 2]]);
    expect(renderedRows.flat().map((row) => [row.id, row.sort_key])).toEqual([
      ["a", 100],
      ["c", 300],
    ]);
    expect(allTasks?.map((task) => [task.id, task.sort_key])).toEqual([
      ["a", 100],
      ["b", 200],
      ["c", 300],
    ]);
  },
);
