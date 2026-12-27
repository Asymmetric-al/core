// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { serveWorkspace } from "../../layout-shell";
import {
  isTaskCountsRead,
  isTaskViewRead,
  renderLoaded,
  taskViewAnswer,
} from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";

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

let tasks: Task[] = [];

beforeEach(() => {
  tasks = [];
  serveTasks(() => taskList(tasks));
});

afterEach(cleanup);

async function showBoard() {
  await renderLoaded(<TasksPage />);
  expect(
    screen.getByRole("button", { name: "Board view", pressed: true }),
  ).toBeTruthy();
}

test("shows an empty state instead of four empty columns when there are no tasks", async () => {
  await showBoard();

  await expect(
    screen.findByRole("heading", { name: "No tasks yet" }),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("Drop tasks here")).toBeNull();
  expect(screen.queryByRole("region", { name: "To do" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add a task" }));
  await expect(
    screen.findByRole("dialog", { name: /task/i }),
  ).resolves.toBeTruthy();
});

test("keeps empty columns as drop targets on a board with tasks", async () => {
  tasks = [makeTask({})];
  await showBoard();

  const inProgress = await screen.findByRole("region", {
    name: "In progress",
  });

  expect(within(inProgress).getByText("Drop tasks here")).toBeTruthy();
  expect(
    within(inProgress).getByRole("button", {
      name: "Add task to In progress",
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "No tasks yet" })).toBeNull();
});

test("keeps the board and its deferred note when only deferred tasks exist", async () => {
  tasks = [makeTask({ status: "deferred", title: "Paused visit" })];
  await showBoard();

  await expect(
    screen.findByText("1 deferred task isn’t shown on the board."),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("region", { name: "To do" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "No tasks yet" })).toBeNull();
});

test("still shows No tasks yet on an empty board when task counts are unavailable", async () => {
  serveWorkspace("missionary-1", (path, init) => {
    if (isTaskViewRead(path, init.method)) {
      return taskViewAnswer(path, []);
    }

    if (isTaskCountsRead(path, init.method)) {
      return Response.json({ error: "Counts unavailable" }, { status: 503 });
    }

    return new Response(null, { status: 404 });
  });

  await showBoard();

  await expect(
    screen.findByRole("heading", { name: "No tasks yet" }),
  ).resolves.toBeTruthy();

  const openTerm = screen.getByText("Open", { selector: "dt" });
  await waitFor(
    () =>
      expect(openTerm.nextElementSibling?.textContent).toBe("—Not available"),
    { timeout: 4000 },
  );
  expect(
    screen.getByText("Add a task to plan your next partner follow-up."),
  ).toBeTruthy();
  expect(screen.queryByText(/Choose All/i)).toBeNull();
  expect(screen.queryByRole("heading", { name: "All caught up" })).toBeNull();
});

test("hands focus to Add task when focus was inside a board that empties, and leaves blurred focus alone", async () => {
  tasks = [makeTask({})];
  await showBoard();

  const cardActions = await screen.findByRole("button", {
    name: "Actions for Call partner",
  });

  cardActions.focus();
  expect(document.activeElement).toBe(cardActions);

  tasks = [];
  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  cardActions.focus();

  await expect(
    screen.findByRole("heading", { name: "No tasks yet" }),
  ).resolves.toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );

  tasks = [makeTask({})];
  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  await screen.findByRole("button", { name: "Actions for Call partner" });

  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }

  expect(document.activeElement).toBe(document.body);

  tasks = [];
  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  await expect(
    screen.findByRole("heading", { name: "No tasks yet" }),
  ).resolves.toBeTruthy();
  expect(document.activeElement).toBe(document.body);
});
