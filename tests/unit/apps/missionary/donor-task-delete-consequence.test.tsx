// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useDonorTasks } from "@asym/lib/hooks";
import { serveWorkspace } from "./layout-shell";
import { answerTaskRead, renderLoaded } from "./task-server";
import { DonorTasksView } from "../../../../apps/missionary/app/donors/donor-tasks";
import type { Task } from "@asym/lib/hooks/use-tasks";

const deleteTask = vi.fn<ReturnType<typeof useDonorTasks>["deleteTask"]>();
let data: Task[] = [];

function DonorTasks() {
  const source = useDonorTasks({ donorId: "donor-anna" });

  const section = (completed: boolean) => ({
    tasks: data.filter(({ status }) => (status === "completed") === completed),
    next: null,
    total: null,
    more: "idle" as const,
  });

  return (
    <DonorTasksView
      donorId="donor-anna"
      donorName="Anna Reyes"
      source={{
        ...source,
        open: section(false),
        completed: section(true),
        loading: false,
        deleteTask,
      }}
    />
  );
}

beforeEach(() => {
  serveWorkspace("missionary-fixture", (path, init) => {
    const read = answerTaskRead(path, init.method, data);

    if (read) {
      return read;
    }

    throw new Error(`Unexpected donor task request ${path}`);
  });
  deleteTask.mockReset().mockResolvedValue(true);
  data = [
    {
      id: "task-anna",
      title: "Thank-you call",
      status: "not_started",
      task_type: "thank_you",
      donor_id: "donor-anna",
      priority: "none",
      sort_key: 1,
      is_auto_generated: false,
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-03T00:00:00.000Z",
    },
  ];
});

afterEach(cleanup);

test("states that deletion removes the task from this partner and from Tasks for good", async () => {
  await renderLoaded(<DonorTasks />);

  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Thank-you call" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Thank-you call?",
  });

  expect(
    dialog.querySelector("[data-slot='alert-dialog-description']")?.textContent,
  ).toBe(
    "This task will be permanently deleted from this partner’s record and from Tasks. This can’t be undone.",
  );
  expect(dialog.textContent).not.toContain("your task list");
  expect(deleteTask).not.toHaveBeenCalled();
});
