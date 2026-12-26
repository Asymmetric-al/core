// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useTasks } from "@asym/lib/hooks";
import {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";
import { renderLoaded } from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import type { Task } from "@asym/lib/hooks/use-tasks";

const deleteTask = vi.fn<ReturnType<typeof useTasks>["deleteTask"]>();
let data: Task[] = [];

function TasksPage() {
  const page = useTasksPageView();
  const source = useTasks({ query: page.query });

  return (
    <TasksPageView
      page={page}
      source={{
        ...source,
        deleteTask,
        tasks: data,
      }}
    />
  );
}

function thankYou(id: string, sortKey: number, donor?: Task["donor"]): Task {
  return {
    id,
    title: "Thank-you call",
    task_type: "thank_you",
    status: "not_started",
    priority: "none",
    sort_key: sortKey,
    is_auto_generated: false,
    donor_id: donor?.id ?? null,
    donor: donor ?? null,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
  };
}

beforeEach(() => {
  data = [
    thankYou("task-anna", 1, { id: "donor-anna", name: "Anna Reyes" }),
    thankYou("task-ben", 2, { id: "donor-ben", name: "Ben Ito" }),
    thankYou("task-unlinked", 3),
    thankYou("task-blank-partner", 4, { id: "donor-blank", name: "   " }),
  ];
  serveTasks(() => taskList(data));
  deleteTask.mockReset().mockResolvedValue(true);
});

afterEach(cleanup);

async function confirmationFor(index: number) {
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  await screen.findByRole("button", { name: "Select tasks" });

  const triggers = await screen.findAllByRole("button", {
    name: "Actions for Thank-you call",
  });

  const trigger = triggers.at(index);

  if (!trigger) {
    throw new Error(`Missing task actions ${index}`);
  }

  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete task" }));

  return await screen.findByRole("alertdialog", { name: "Delete task" });
}

test("names the linked partner so same-titled tasks have distinct confirmations", async () => {
  await renderLoaded(<TasksPage />);

  const dialog = await confirmationFor(1);

  const description = dialog.querySelector(
    "[data-slot='alert-dialog-description']",
  );

  expect(description?.textContent).toBe(
    "“Thank-you call” for Ben Ito will be permanently deleted from Tasks and from the partner’s record. This can’t be undone.",
  );
  expect(dialog.textContent).not.toContain("Anna Reyes");
  expect(deleteTask).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
  await vi.waitFor(() =>
    expect(deleteTask).toHaveBeenCalledExactlyOnceWith(data[1]),
  );
});

test("states the permanent consequence for a task with no partner", async () => {
  await renderLoaded(<TasksPage />);

  const dialog = await confirmationFor(2);

  expect(
    dialog.querySelector("[data-slot='alert-dialog-description']")?.textContent,
  ).toBe(
    "“Thank-you call” will be permanently deleted from Tasks. This can’t be undone.",
  );
  expect(dialog.textContent).not.toContain("Are you sure");
});

test("falls back to unlinked consequence when partner name is whitespace-only", async () => {
  await renderLoaded(<TasksPage />);

  const dialog = await confirmationFor(3);

  expect(
    dialog.querySelector("[data-slot='alert-dialog-description']")?.textContent,
  ).toBe(
    "“Thank-you call” will be permanently deleted from Tasks. This can’t be undone.",
  );
});
