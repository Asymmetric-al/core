// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Task } from "@asym/lib/hooks/use-tasks";

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";
import { renderLoaded } from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import type { TaskAnswer } from "./task-requests";

function open(count: number): Task[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `task-${String(index + 1).padStart(3, "0")}`,
    title: `Visit ${index + 1}`,
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: index,
    is_auto_generated: false,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  }));
}

async function showPage(
  tasks: Task[],
  more: () => TaskAnswer | Promise<TaskAnswer> = () => taskList(tasks),
) {
  serveTasks((path) => (path.includes("cursor=") ? more() : taskList(tasks)));
  await renderLoaded(<TasksPage />);
}

const isShown = (title: string) => screen.queryAllByText(title).length > 0;

beforeEach(() => {
  vi.spyOn(console, "error").mockReturnValue();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("the list shows 50 tasks, then the rest below them with focus on the first new one", async () => {
  await showPage(open(60));
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  const more = await screen.findByRole("button", { name: "Load more tasks" });
  await waitFor(() => expect(isShown("Visit 50")).toBe(true));
  expect(isShown("Visit 51")).toBe(false);

  more.focus();
  fireEvent.click(more);

  const added = await screen.findByRole("checkbox", {
    name: "Mark Visit 51 complete",
  });

  await waitFor(() => expect(document.activeElement).toBe(added));
  expect(isShown("Visit 60")).toBe(true);
  expect(screen.queryByRole("button", { name: "Load more tasks" })).toBeNull();
});

test("a board column shows 25 cards under its full count, then the rest", async () => {
  await showPage(open(30));
  await screen.findByRole("heading", { name: "To do 30" });
  expect(isShown("Visit 25")).toBe(true);
  expect(isShown("Visit 26")).toBe(false);
  fireEvent.click(
    screen.getByRole("button", { name: "Load more tasks: To do" }),
  );
  await waitFor(() => expect(isShown("Visit 30")).toBe(true));
  expect(screen.queryByRole("button", { name: /^Load more tasks/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "To do 30" })).toBeTruthy();
});

test("a page that fails to load keeps the shown tasks and the focus, and can be asked for again", async () => {
  let fails = true;
  const tasks = open(60);
  await showPage(tasks, () =>
    fails ? Response.json({ error: "Busy" }, { status: 503 }) : taskList(tasks),
  );
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  const more = await screen.findByRole("button", { name: "Load more tasks" });
  more.focus();
  fireEvent.click(more);
  await expect(
    screen.findByText("Couldn’t load more tasks."),
  ).resolves.toBeTruthy();
  expect(document.activeElement).toBe(more);
  expect(isShown("Visit 50")).toBe(true);

  fails = false;
  fireEvent.click(more);
  await waitFor(() => expect(isShown("Visit 60")).toBe(true));
  expect(screen.queryByText("Couldn’t load more tasks.")).toBeNull();
});
