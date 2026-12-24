// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { useTasks } from "@asym/lib/hooks";
import {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";
import { TaskKanbanBoard } from "../../../../../../packages/missionary/components/task-kanban-board";
import { renderWithQueries } from "../../task-server";
import { jsonBody, serveTasks, taskList } from "./task-requests";
import type { Task } from "@asym/lib/hooks/use-tasks";

const server = {
  tasks: new Array<Task>(),
  answerMove: (_saves: boolean) => {},
};

const sent: unknown[] = [];
const moves: Promise<void>[] = [];
const results: (boolean | "changed")[] = [];

function saveMove(init: RequestInit) {
  sent.push(jsonBody(init));

  return new Promise<Response>((resolve) => {
    server.answerMove = (saves) => {
      if (!saves) {
        resolve(Response.json({ error: "Move failed" }, { status: 500 }));

        return;
      }

      server.tasks = server.tasks.map((task) =>
        task.id === "a" ? { ...task, sort_key: 400 } : task,
      );
      resolve(Response.json({ ok: true }));
    };
  });
}

function MoveBoard(props: React.ComponentProps<typeof TaskKanbanBoard>) {
  const { tasks, onMoveTask } = props;

  async function move() {
    results.push(await onMoveTask("a", "not_started", 1));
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
  const page = useTasksPageView();
  const source = useTasks({ query: page.query });

  return <TasksPageView source={source} page={page} board={MoveBoard} />;
}

function shownIds() {
  return screen.getByRole("status", { name: "Shown task IDs" }).textContent;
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

  server.tasks = [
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
  sent.length = 0;
  results.length = 0;
  serveTasks(
    () => taskList(server.tasks),
    (path, init) =>
      path === "/api/missionary/tasks/a" && init.method === "PATCH"
        ? saveMove(init)
        : undefined,
  );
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
  "a move on the %s-filtered board names its shown neighbours, so the server places it in the whole column, and keeps result %s",
  async (filter, success) => {
    renderWithQueries(<TasksPage />);
    await waitFor(() => expect(shownIds()).toBe("a,b,c"));

    if (filter === "search") {
      fireEvent.change(screen.getByRole("textbox", { name: "Search" }), {
        target: { value: "shown" },
      });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Refine" }));
      fireEvent.click(
        await screen.findByRole("menuitemradio", {
          name: filter === "type" ? "Call" : "High",
        }),
      );
    }

    await waitFor(() => expect(shownIds()).toBe("a,c"));

    if (filter !== "search") {
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    }

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Move A after C" }));
    await waitFor(() => expect(shownIds()).toBe("c,a"));
    await waitFor(() => expect(sent).toHaveLength(1));
    server.answerMove(success);

    await Promise.all(moves.splice(0));
    await waitFor(() => expect(results).toEqual([success]));
    expect(sent).toEqual([
      { status: "not_started", place: { before_id: "c", after_id: null } },
    ]);
    await waitFor(() => expect(shownIds()).toBe(success ? "c,a" : "a,c"));
  },
);
