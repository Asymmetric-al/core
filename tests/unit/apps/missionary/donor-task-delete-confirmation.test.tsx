// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useDonorTasks } from "@asym/lib/hooks";
import { serveWorkspace } from "./layout-shell";
import { answerTaskRead, renderLoaded, renderWithQueries } from "./task-server";
import {
  DonorTasks as ConnectedTasks,
  DonorTasksView,
} from "../../../../apps/missionary/app/donors/donor-tasks";
import type { Task } from "@asym/lib/hooks/use-tasks";

const tasks = {
  deleteTask: vi.fn<ReturnType<typeof useDonorTasks>["deleteTask"]>(),
  data: new Array<Task>(),
  loading: false,
};

function DonorTasks(props: { donorId: string; donorName: string }) {
  const source = useDonorTasks({ donorId: props.donorId });

  const section = (completed: boolean) => ({
    tasks: tasks.data.filter(
      ({ status }) => (status === "completed") === completed,
    ),
    next: null,
    total: null,
    more: "idle" as const,
  });

  return (
    <DonorTasksView
      {...props}
      source={{
        ...source,
        open: section(false),
        completed: section(true),
        loading: tasks.loading,
        deleteTask: tasks.deleteTask,
      }}
    />
  );
}

beforeEach(() => {
  serveWorkspace("missionary-fixture", (path, init) => {
    const read = answerTaskRead(path, init.method, tasks.data);

    if (read) {
      return read;
    }

    throw new Error(`Unexpected donor task request ${path}`);
  });
  tasks.loading = false;
  tasks.deleteTask.mockReset().mockResolvedValue(true);
  tasks.data = [
    {
      id: "task-anna",
      title: "Call Anna",
      status: "completed",
      task_type: "to_do",
      donor_id: "donor-anna",
      priority: "none",
      sort_key: 1,
      is_auto_generated: false,
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-03T00:00:00.000Z",
      completed_at: "2026-10-03T00:00:00.000Z",
    },
  ];
});

afterEach(cleanup);

test("keeps Add Task disabled until the initial list finishes loading", async () => {
  tasks.loading = true;

  const view = await renderLoaded(
    <DonorTasks donorId="donor-anna" donorName="Anna" />,
  );

  const add = screen.getByRole("button", { name: "Add task" });
  expect(add.getAttribute("aria-disabled")).toBe("true");
  tasks.loading = false;
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  expect(add.getAttribute("aria-disabled")).not.toBe("true");
});

test("keeps confirmation and keyboard focus through a task refresh", async () => {
  const view = await renderLoaded(
    <DonorTasks donorId="donor-anna" donorName="Anna" />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Delete Call Anna" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));

  tasks.loading = true;
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(document.activeElement).toBe(cancel);
  expect(tasks.deleteTask).not.toHaveBeenCalled();
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});

test("retains pending deletion, error and retry through task refreshes", async () => {
  let finish = (_success: boolean) => {};

  tasks.deleteTask.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );

  const view = await renderLoaded(
    <DonorTasks donorId="donor-anna" donorName="Anna" />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Delete Call Anna" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  const confirm = within(dialog).getByRole("button", { name: "Delete task" });
  confirm.focus();
  fireEvent.click(confirm);

  tasks.loading = true;
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).getByRole("status").textContent).toContain(
    "Deleting Call Anna",
  );
  fireEvent.click(confirm);
  fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
  expect(tasks.deleteTask).toHaveBeenCalledOnce();
  expect(screen.getByRole("alertdialog")).toBe(dialog);

  await act(async () => finish(false));
  expect(within(dialog).getByRole("alert").textContent).toContain(
    "Could not delete this task",
  );
  tasks.loading = false;
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).getByRole("alert").textContent).toContain(
    "Could not delete this task",
  );
  tasks.deleteTask.mockResolvedValue(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(tasks.deleteTask).toHaveBeenCalledTimes(2);
  expect(tasks.deleteTask.mock.calls).toEqual([
    [tasks.data[0]],
    [tasks.data[0]],
  ]);
});

test("requires confirmation for the exact task and Cancel preserves it", async () => {
  await renderLoaded(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  const trigger = screen.getByRole("button", { name: "Delete Call Anna" });
  trigger.focus();
  fireEvent.click(trigger);

  expect(tasks.deleteTask).not.toHaveBeenCalled();

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  expect(dialog.textContent).toContain("Call Anna");
  const cancel = screen.getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(tasks.deleteTask).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("confirms menu deletion and restores focus to the still-mounted actions trigger", async () => {
  tasks.data = [
    {
      id: "task-anna",
      title: "Call Anna",
      status: "not_started",
      task_type: "to_do",
      donor_id: "donor-anna",
      priority: "none",
      sort_key: 1,
      is_auto_generated: false,
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-03T00:00:00.000Z",
    },
  ];
  await renderLoaded(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  const trigger = screen.getByRole("button", { name: "Actions for Call Anna" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  expect(tasks.deleteTask).not.toHaveBeenCalled();
  await screen.findByRole("alertdialog", { name: "Delete Call Anna?" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("performs one explicit deletion, keeps pending feedback and recovers focus after removal", async () => {
  let finish = (_success: boolean) => {};

  tasks.deleteTask.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );

  const view = await renderLoaded(
    <DonorTasks donorId="donor-anna" donorName="Anna" />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Delete Call Anna" }));
  expect(tasks.deleteTask).not.toHaveBeenCalled();

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  const confirm = within(dialog).getByRole("button", { name: "Delete task" });
  confirm.focus();
  act(() => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });

  expect(tasks.deleteTask).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: "task-anna" }),
  );
  await waitFor(() =>
    expect(confirm.getAttribute("aria-disabled")).toBe("true"),
  );
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).getByRole("status").textContent).toContain(
    "Deleting Call Anna",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  await act(async () => {
    tasks.data = [];
    finish(true);
  });
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});

test("moves focus to Add task when the deleted row leaves after the dialog has closed", async () => {
  const view = await act(async () =>
    renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />),
  );

  const trigger = screen.getByRole("button", { name: "Delete Call Anna" });
  trigger.focus();
  fireEvent.click(trigger);

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(trigger.isConnected).toBe(true);

  tasks.data = [];
  view.rerender(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  expect(trigger.isConnected).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});

test.each(["false", "throw"])(
  "keeps the exact task open with an error when deletion returns %s",
  async (result) => {
    if (result === "false") {
      tasks.deleteTask.mockResolvedValue(false);
    } else {
      tasks.deleteTask.mockRejectedValue(new Error("Offline fixture"));
    }

    await renderLoaded(<DonorTasks donorId="donor-anna" donorName="Anna" />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Call Anna" }));
    expect(tasks.deleteTask).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete Call Anna?",
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete task" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Could not delete this task",
    );
    expect(tasks.deleteTask).toHaveBeenCalledOnce();
    expect(
      within(dialog)
        .getByRole("button", { name: "Delete task" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  },
);

test("Escape cancels an idle confirmation without deletion and restores focus", async () => {
  await renderLoaded(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  const trigger = screen.getByRole("button", { name: "Delete Call Anna" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(tasks.deleteTask).not.toHaveBeenCalled();

  const dialog = await screen.findByRole("alertdialog", {
    name: "Delete Call Anna?",
  });

  fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(tasks.deleteTask).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("the partner task list loads this donor's tasks and enables Add after the response", async () => {
  renderWithQueries(<ConnectedTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("button", { name: "Delete Call Anna" });
  expect(
    screen
      .getByRole("button", { name: "Add task" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
});

test("shows the answer's own words, and closes when the task was changed", async () => {
  const unknown =
    "We couldn’t tell whether this task was deleted. Try again: that is safe.";

  tasks.deleteTask.mockResolvedValueOnce({
    saved: false,
    reason: "failed",
    message: unknown,
  });
  await renderLoaded(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete Call Anna" }));
  const dialog = await screen.findByRole("alertdialog");
  const confirm = within(dialog).getByRole("button", { name: /^Delete/ });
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
