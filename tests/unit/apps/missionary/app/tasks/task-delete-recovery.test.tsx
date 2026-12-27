// @vitest-environment jsdom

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

import { useTasks } from "@asym/lib/hooks";
import {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";
import { renderLoaded } from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import type { Task } from "@asym/lib/hooks/use-tasks";

const tasks = {
  data: new Array<Task>(),
  deleteTask: vi.fn<ReturnType<typeof useTasks>["deleteTask"]>(),
  completeTask: vi.fn<ReturnType<typeof useTasks>["completeTask"]>(),
  reopenTask: vi.fn<ReturnType<typeof useTasks>["reopenTask"]>(),
  moveTask: vi.fn<ReturnType<typeof useTasks>["moveTask"]>(),
};

function TasksPage() {
  const page = useTasksPageView();
  const source = useTasks({ query: page.query });

  return (
    <TasksPageView
      page={page}
      source={{
        ...source,
        deleteTask: tasks.deleteTask,
        completeTask: tasks.completeTask,
        reopenTask: tasks.reopenTask,
        moveTask: tasks.moveTask,
        tasks: tasks.data.filter(
          ({ status }) => page.viewMode === "board" || status === "not_started",
        ),
      }}
    />
  );
}

const task: Task = {
  id: "task-delete-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-05T00:00:00Z",
  updated_at: "2026-10-05T00:00:00Z",
};

beforeEach(() => {
  tasks.data = [task];
  serveTasks(() => taskList(tasks.data));
  tasks.deleteTask.mockReset().mockResolvedValue(true);
});

afterEach(cleanup);

async function openDeleteConfirmation(view = "List view") {
  fireEvent.click(screen.getByRole("button", { name: view }));

  const trigger = await screen.findByRole("button", {
    name: "Actions for Call partner",
  });

  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete task" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete task",
  });

  expect(dialog.textContent).toContain(task.title);
  expect(tasks.deleteTask).not.toHaveBeenCalled();

  return { dialog, trigger };
}

test("keeps the same task confirmation open with an error when deletion returns false", async () => {
  tasks.deleteTask.mockResolvedValue(false);
  await renderLoaded(<TasksPage />);
  const { dialog } = await openDeleteConfirmation();

  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));

  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "Could not delete this task",
  );
  expect(screen.getByRole("alertdialog", { name: "Delete task" })).toBe(dialog);
  expect(tasks.deleteTask).toHaveBeenCalledExactlyOnceWith(task);
});

test("shows the answer's own words, and closes when the task was changed", async () => {
  const unknown =
    "We couldn’t tell whether this task was deleted. Try again: that is safe.";

  tasks.deleteTask.mockResolvedValueOnce({
    saved: false,
    reason: "failed",
    message: unknown,
  });
  await renderLoaded(<TasksPage />);
  const { dialog } = await openDeleteConfirmation();
  const confirm = within(dialog).getByRole("button", { name: "Delete task" });
  fireEvent.click(confirm);
  expect((await within(dialog).findByRole("alert")).textContent).toBe(unknown);

  tasks.deleteTask.mockResolvedValueOnce({
    saved: false,
    reason: "changed",
    message: "Changed",
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test.each(["false", "rejection", "throw"])(
  "announces a %s deletion failure and retries the same task successfully",
  async (result) => {
    if (result === "false") {
      tasks.deleteTask.mockResolvedValueOnce(false);
    } else if (result === "rejection") {
      tasks.deleteTask.mockRejectedValueOnce(new Error("Offline fixture"));
    } else {
      tasks.deleteTask.mockImplementationOnce(() => {
        throw new Error("Offline fixture");
      });
    }

    await renderLoaded(<TasksPage />);
    const { dialog } = await openDeleteConfirmation();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete task" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Could not delete this task",
    );
    expect(screen.getByRole("alertdialog", { name: "Delete task" })).toBe(
      dialog,
    );
    expect(dialog.textContent).toContain(task.title);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete task" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(tasks.deleteTask.mock.calls).toEqual([[task], [task]]);
    expect(tasks.completeTask).not.toHaveBeenCalled();
    expect(tasks.reopenTask).not.toHaveBeenCalled();
    expect(tasks.moveTask).not.toHaveBeenCalled();
  },
);

test("keeps one pending deletion focused and prevents Cancel or Escape from abandoning it", async () => {
  let finish = (_success: boolean) => {};

  tasks.deleteTask.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  await renderLoaded(<TasksPage />);
  const { dialog } = await openDeleteConfirmation();
  const confirm = within(dialog).getByRole("button", { name: "Delete task" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ),
  );
  act(() => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });

  expect(tasks.deleteTask).toHaveBeenCalledOnce();
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).getByRole("status").textContent).toContain(
    "Deleting Call partner",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
  expect(screen.getByRole("alertdialog")).toBe(dialog);

  await act(async () => finish(false));
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "Could not delete this task",
  );
  expect(within(dialog).queryByRole("status")).toBeNull();
  expect(
    within(dialog)
      .getByRole("button", { name: "Delete task" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
  expect(tasks.deleteTask).toHaveBeenCalledOnce();
});

test.each(["Cancel", "Escape"])(
  "%s preserves the task without deletion and restores its actions trigger",
  async (action) => {
    await renderLoaded(<TasksPage />);
    const { dialog, trigger } = await openDeleteConfirmation();
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    if (action === "Cancel") {
      fireEvent.click(cancel);
    } else {
      fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
    }

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(tasks.deleteTask).not.toHaveBeenCalled();
    expect(
      screen.getByRole("checkbox", { name: "Mark Call partner complete" }),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  },
);

test("closes only after successful deletion and focuses Add Task after the row is removed", async () => {
  let finish = (_success: boolean) => {};

  tasks.deleteTask.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const view = await renderLoaded(<TasksPage />);
  const { dialog } = await openDeleteConfirmation();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(screen.getByRole("status").textContent).toContain(
    "Deleting Call partner",
  );

  await act(async () => {
    tasks.data = [];
    finish(true);
  });
  view.rerender(<TasksPage />);

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    screen.queryByRole("checkbox", { name: "Mark Call partner complete" }),
  ).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
  expect(tasks.deleteTask).toHaveBeenCalledOnce();
});

test("on the board focus does not go to the deleted card while it is still shown", async () => {
  const next: Task = { ...task, id: "next", title: "Thank Ana", sort_key: 2 };
  tasks.data = [task, next];
  const view = await renderLoaded(<TasksPage />);
  const { dialog, trigger } = await openDeleteConfirmation("Board view");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(trigger.isConnected).toBe(true);

  const nextCard = screen.getByRole("button", {
    name: "Actions for Thank Ana",
  });

  await waitFor(() => expect(document.activeElement).toBe(nextCard));

  tasks.data = [next];
  view.rerender(<TasksPage />);
  await waitFor(() => expect(trigger.isConnected).toBe(false));
  expect(document.activeElement).toBe(nextCard);
});

test("recovers focus when refreshed task data removes the row from the active filter", async () => {
  const view = await renderLoaded(<TasksPage />);
  const { dialog, trigger } = await openDeleteConfirmation();
  tasks.data = [{ ...task, status: "completed" }];
  view.rerender(<TasksPage />);
  await waitFor(() => expect(trigger.isConnected).toBe(false));
  expect(screen.getByRole("alertdialog")).toBe(dialog);

  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(tasks.deleteTask).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});
