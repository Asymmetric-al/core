// @vitest-environment jsdom

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { useTasks } from "@asym/lib/hooks";
import type { Task } from "@asym/lib/hooks/use-tasks";
import { DonorTasks } from "../../../../../../apps/missionary/app/donors/donor-tasks";
import TasksPage, {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";
import { renderLoaded } from "../../task-server";
import { jsonBody, serveTasks, taskList } from "./task-requests";
import type { TaskAnswer } from "./task-requests";

afterEach(cleanup);

const task: Task = {
  id: "task-1",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
};

function failure(error: string) {
  return Response.json({ error }, { status: 500 });
}

function failedRead() {
  const retry = Promise.withResolvers<TaskAnswer>();
  const refresh = vi.fn(() => retry.promise);
  const first = failure("Fixture load failure");
  let initial = true;
  serveTasks(() => {
    if (initial) {
      initial = false;

      return first;
    }

    return refresh();
  });

  return { retry, refresh };
}

async function startRetry() {
  const { retry, refresh } = failedRead();
  await renderLoaded(<TasksPage />);
  const button = await screen.findByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");

  return { retry, button };
}

test("keeps focus on Try again while tasks reload, then lands on the page heading", async () => {
  const { retry, button } = await startRetry();
  await act(async () => retry.resolve(taskList([task])));
  await waitFor(() => expect(button.isConnected).toBe(false));
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Tasks" }),
  );
});

test("leaves focus on Try again when the tasks still can't load", async () => {
  const { retry, button } = await startRetry();
  await act(async () => retry.resolve(failure("Still failing")));
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("alert").textContent).toContain("Still failing");
});

test("lands on the page heading when the tasks recover on their own while Try again has focus", async () => {
  const { retry } = failedRead();
  const reconnect = vi.fn<() => Promise<void>>();

  function ConnectedTasks() {
    const page = useTasksPageView();
    const source = useTasks({ query: page.query });
    React.useEffect(() => {
      reconnect.mockImplementation(source.refresh);
    }, [source.refresh]);

    return <TasksPageView source={source} page={page} />;
  }

  await renderLoaded(<ConnectedTasks />);
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();

  // A refetch the missionary did not ask for (on reconnect, say) loads the
  // tasks, removing the button the keyboard is on.
  await act(async () => {
    const done = reconnect();
    retry.resolve(taskList([task]));
    await done;
  });
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Tasks" }),
  );
});

test("announces again when the tasks fail with the same message", async () => {
  const { retry } = failedRead();
  await renderLoaded(<TasksPage />);
  const firstAlert = screen.getByRole("alert");
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await act(async () => retry.resolve(failure("Fixture load failure")));
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(button);
  const alert = screen.getByRole("alert");
  // A new alert node, so the unchanged message is read out again.
  expect(alert).not.toBe(firstAlert);
  expect(alert.textContent).toContain("Fixture load failure");
});

test("Refresh tasks joins a pending read so a refusal clears loaded tasks", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();
  const answers = [taskList([task]), pending.promise];
  const read = vi.fn(() => answers.shift() ?? failure("Later failure"));
  serveTasks(read);
  await renderLoaded(<TasksPage />);
  await screen.findByText("Call partner");

  const refresh = screen.getByRole("button", { name: "Refresh tasks" });
  fireEvent.click(refresh);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  fireEvent.click(refresh);
  await act(async () => {
    pending.resolve(
      Response.json({ error: "Access refused" }, { status: 403 }),
    );
  });

  await waitFor(() => expect(screen.queryByText("Call partner")).toBeNull());
  await screen.findByRole("button", { name: "Try again" });
  expect(read).toHaveBeenCalledTimes(2);
});

test("replaces loaded tasks with Try again on a transient 500 refresh and keeps focus across retries (REQ28-Q08)", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();
  let answer: TaskAnswer | Promise<TaskAnswer> = taskList([task]);
  const read = vi.fn(() => answer);
  serveTasks(read);

  const { getQueryClient } = await import("@asym/database/providers");

  await renderLoaded(<TasksPage />);
  await screen.findByText("Call partner");

  const search = screen.getByPlaceholderText<HTMLInputElement>("Search tasks…");

  fireEvent.change(search, { target: { value: "partner" } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

  answer = failure("Server error");

  await act(async () => {
    await getQueryClient().refetchQueries({
      queryKey: ["missionary", "tasks"],
      type: "active",
    });
  });

  await screen.findByText("We couldn’t load your tasks");
  expect(screen.queryByText("Call partner")).toBeNull();
  expect(screen.queryByText(/last loaded tasks/)).toBeNull();
  expect(search.value).toBe("partner");

  answer = pending.promise;
  const beforeRetry = read.mock.calls.length;
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(beforeRetry + 1));
  expect(retry.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => pending.resolve(failure("Unavailable")));
  await waitFor(() =>
    expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(retry);
  expect(screen.queryByText("Call partner")).toBeNull();
  answer = taskList([task]);
  fireEvent.click(retry);
  await screen.findByText("Call partner");
  expect(retry.isConnected).toBe(false);
  expect(search.value).toBe("partner");
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Tasks" }),
  );
});

test("does not restore withheld stale tasks when changing a filter during an outage (REQ28-Q08)", async () => {
  const filtered = Promise.withResolvers<TaskAnswer>();
  let answer: TaskAnswer | Promise<TaskAnswer> = taskList([task]);
  const read = vi.fn(() => answer);
  serveTasks(read);

  const { getQueryClient } = await import("@asym/database/providers");

  await renderLoaded(<TasksPage />);
  await screen.findByText("Call partner");

  answer = failure("Server error");

  await act(async () => {
    await getQueryClient().refetchQueries({
      queryKey: ["missionary", "tasks"],
      type: "active",
    });
  });

  await screen.findByText("We couldn’t load your tasks");
  expect(screen.queryByText("Call partner")).toBeNull();

  answer = filtered.promise;
  const callsBeforeFilter = read.mock.calls.length;

  fireEvent.change(
    screen.getByPlaceholderText<HTMLInputElement>("Search tasks…"),
    { target: { value: "fresh" } },
  );

  await waitFor(() =>
    expect(read).toHaveBeenCalledTimes(callsBeforeFilter + 1),
  );
  expect(screen.queryByText("Call partner")).toBeNull();

  await act(async () =>
    filtered.resolve(
      taskList([{ ...task, id: "task-2", title: "Fresh match" }]),
    ),
  );

  await screen.findByText("Fresh match");
  expect(screen.queryByText("Call partner")).toBeNull();
});

test("does not resurface earlier unfiltered tasks when changing search after a filtered outage (REQ28-Q08)", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();
  let answer: TaskAnswer | Promise<TaskAnswer> = taskList([task]);
  const read = vi.fn(() => answer);
  serveTasks(read);

  await renderLoaded(<TasksPage />);
  await screen.findByText("Call partner");

  const search = screen.getByPlaceholderText<HTMLInputElement>("Search tasks…");

  answer = failure("Server error");
  fireEvent.change(search, { target: { value: "a" } });
  await screen.findByText("We couldn’t load your tasks");
  expect(screen.queryByText("Call partner")).toBeNull();

  answer = pending.promise;
  const callsBeforeSecondSearch = read.mock.calls.length;
  fireEvent.change(search, { target: { value: "ab" } });

  await waitFor(() =>
    expect(read).toHaveBeenCalledTimes(callsBeforeSecondSearch + 1),
  );
  expect(screen.queryByText("Call partner")).toBeNull();
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(screen.queryByText("No matching tasks")).toBeNull();

  await act(async () =>
    pending.resolve(taskList([{ ...task, id: "task-2", title: "Found ab" }])),
  );

  await screen.findByText("Found ab");
  expect(screen.queryByText("Call partner")).toBeNull();
});

test("does not resurface earlier unfiltered tasks when clearing search after a filtered outage (REQ28-Q08)", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();
  let answer: TaskAnswer | Promise<TaskAnswer> = taskList([task]);
  const read = vi.fn(() => answer);
  serveTasks(read);

  await renderLoaded(<TasksPage />);
  await screen.findByText("Call partner");

  const search = screen.getByPlaceholderText<HTMLInputElement>("Search tasks…");

  answer = failure("Server error");
  fireEvent.change(search, { target: { value: "a" } });
  await screen.findByText("We couldn’t load your tasks");
  expect(screen.queryByText("Call partner")).toBeNull();

  answer = pending.promise;
  const callsBeforeClear = read.mock.calls.length;
  fireEvent.change(search, { target: { value: "" } });

  expect(screen.queryByText("Call partner")).toBeNull();
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(screen.queryByText("No matching tasks")).toBeNull();

  await waitFor(() => expect(read).toHaveBeenCalledTimes(callsBeforeClear + 1));
  expect(screen.queryByText("Call partner")).toBeNull();
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(screen.queryByText("No matching tasks")).toBeNull();

  await act(async () =>
    pending.resolve(
      taskList([{ ...task, id: "task-3", title: "Fresh unfiltered task" }]),
    ),
  );

  await screen.findByText("Fresh unfiltered task");
  expect(screen.queryByText("Call partner")).toBeNull();
});

test("keeps the loaded empty board during the first manual refresh", async () => {
  const pending = Promise.withResolvers<TaskAnswer>();

  const read = vi
    .fn<() => TaskAnswer | Promise<TaskAnswer>>()
    .mockReturnValueOnce(taskList([]))
    .mockReturnValue(pending.promise);

  serveTasks(read);
  await renderLoaded(<TasksPage />);
  const empty = await screen.findByRole("heading", { name: "No tasks yet" });

  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("heading", { name: "No tasks yet" })).toBe(empty);

  await act(async () => pending.resolve(taskList([task])));
  await screen.findByText("Call partner");
  expect(screen.queryByText("No tasks yet")).toBeNull();
});

async function failedEmptyBoard() {
  const pending = Promise.withResolvers<TaskAnswer>();

  const read = vi
    .fn<() => TaskAnswer | Promise<TaskAnswer>>()
    .mockReturnValueOnce(taskList([]))
    .mockReturnValueOnce(failure("Server error"))
    .mockReturnValue(pending.promise);

  serveTasks(read);
  const { getQueryClient } = await import("@asym/database/providers");
  await renderLoaded(<TasksPage />);
  await screen.findByRole("heading", { name: "No tasks yet" });
  const client = getQueryClient();
  await act(() =>
    client.refetchQueries({ queryKey: ["missionary", "tasks", "view"] }),
  );
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByRole("heading", { name: "No tasks yet" })).toBeNull();

  return { client, pending, read, retry };
}

test("keeps Try again mounted while reloading an empty task board after a 500 (REQ28-Q08)", async () => {
  const { pending, read, retry } = await failedEmptyBoard();
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText(/last loaded tasks/)).toBeNull();
  expect(screen.queryByRole("heading", { name: "No tasks yet" })).toBeNull();
  await act(async () => pending.resolve(taskList([task])));
  await screen.findByText("Call partner");
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("stale counts cannot make a list that has never loaded look empty", async () => {
  const { client, pending, read } = await failedEmptyBoard();
  await act(() =>
    client.refetchQueries({ queryKey: ["missionary", "tasks", "counts"] }),
  );
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(screen.queryByText(/last loaded tasks/)).toBeNull();
  expect(screen.queryByText("No tasks yet")).toBeNull();
  expect(screen.queryByText("All caught up")).toBeNull();
  await act(async () => pending.resolve(taskList([task])));
  await screen.findByText("Call partner");
});

test("the donor panel replaces stale tasks with Try again on a 500 refresh and returns focus to Add task (REQ28-Q08)", async () => {
  const donorTask = { ...task, donor_id: "donor-1" };
  const fresh = taskList([donorTask]);
  const pending = Promise.withResolvers<TaskAnswer>();
  let answer: TaskAnswer | Promise<TaskAnswer> = fresh;
  serveTasks(() => answer);
  const { getQueryClient } = await import("@asym/database/providers");
  await renderLoaded(<DonorTasks donorId="donor-1" donorName="Dawn" />);
  await screen.findByText("Call partner");
  answer = failure("Server error");
  await act(async () => {
    await getQueryClient().refetchQueries({
      queryKey: ["missionary", "tasks"],
    });
  });
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Call partner")).toBeNull();
  expect(screen.queryByText(/last loaded tasks/)).toBeNull();
  answer = pending.promise;
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  expect(document.activeElement).toBe(retry);
  expect(screen.queryByText("Call partner")).toBeNull();
  await act(async () => pending.resolve(fresh));
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(screen.getByText("Call partner")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add task" }),
  );
});

function completions(count: number) {
  return Array.from({ length: count }, (_, index): Task => ({
    ...task,
    id: `done-${index + 1}`,
    title: `Completion ${index + 1}`,
    donor_id: "donor-1",
    status: "completed",
    row_version: 1,
    sort_key: index,
  }));
}

test("hides stale completions on a 503 continuation refresh and restores all loaded pages once both retries finish (REQ28-Q08)", async () => {
  const rows = [{ ...task, donor_id: "donor-1" }, ...completions(55)];
  const pending = Promise.withResolvers<TaskAnswer>();
  let open: TaskAnswer | Promise<TaskAnswer> = rows;
  let older: TaskAnswer = rows;
  serveTasks((path) => {
    if (path.includes("view=open")) {
      return open;
    }

    return path.includes("cursor=") ? older : rows;
  });
  const { getQueryClient } = await import("@asym/database/providers");
  const client = getQueryClient();
  const views = ["missionary", "tasks", "view"];
  await renderLoaded(<DonorTasks donorId="donor-1" donorName="Dawn" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Load more tasks: Completed" }),
  );
  await screen.findByText("Completion 55");
  older = Response.json({ error: "Busy" }, { status: 503 });
  await act(() => client.refetchQueries({ queryKey: views }));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Completion 55")).toBeNull();
  expect(screen.queryByText("Call partner")).toBeNull();
  older = rows;
  open = pending.promise;
  fireEvent.click(retry);
  await waitFor(() => {
    expect(client.isFetching({ queryKey: [...views, { view: "open" }] })).toBe(
      1,
    );
    expect(
      client.getQueryCache().find({
        queryKey: [...views, { view: "completed" }],
        exact: false,
      })?.state.status,
    ).toBe("success");
  });

  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText("Completion 55")).toBeNull();
  expect(screen.queryByText("Call partner")).toBeNull();
  await act(async () => pending.resolve(rows));
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(screen.getByText("Completion 55")).toBeTruthy();
  expect(screen.getByText("Call partner")).toBeTruthy();
});

test.each([403, 404, 410])(
  "withdraws the partner task confirmation when the next page returns %i",
  async (status) => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    onTestFinished(() => error.mockRestore());
    const rows = completions(6);
    const page = Promise.withResolvers<Response>();
    const sent: string[] = [];
    serveTasks(
      (path) => (path.includes("cursor=") ? page.promise : rows),
      (path, init) => {
        sent.push(`${init.method} ${path}`);

        return Response.json({ error: "Access refused" }, { status: 403 });
      },
    );
    await renderLoaded(<DonorTasks donorId="donor-1" donorName="Dawn" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Load more tasks: Completed" }),
    );
    await screen.findByRole("button", { name: "Loading tasks: Completed" });
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Completion 1" }),
    );
    await screen.findByRole("alertdialog", { name: "Delete Completion 1?" });
    await act(async () =>
      page.resolve(Response.json({ error: "Access refused" }, { status })),
    );
    await screen.findByText("Couldn’t load tasks for Dawn.");
    expect(screen.queryByText("Completion 1")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Delete task" })).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(sent).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Completion 1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  },
);

test("closes the partner task editor when a pending page withdraws access", async () => {
  const error = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => error.mockRestore());
  const rows = [{ ...task, donor_id: "donor-1" }, ...completions(6)];
  const page = Promise.withResolvers<Response>();
  serveTasks((path) => (path.includes("cursor=") ? page.promise : rows));
  await renderLoaded(<DonorTasks donorId="donor-1" donorName="Dawn" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Load more tasks: Completed" }),
  );
  await screen.findByRole("button", { name: "Loading tasks: Completed" });
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Call partner" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await screen.findByRole("dialog", { name: "Edit Task" });
  await act(async () =>
    page.resolve(Response.json({ error: "Access refused" }, { status: 403 })),
  );
  await screen.findByText("Couldn’t load tasks for Dawn.");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Call partner");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("restores the partner edit after a worker setup interruption and a failed completed read", async () => {
  const rows = [{ ...task, donor_id: "donor-1" }, ...completions(1)];
  let completed: TaskAnswer = rows;
  serveTasks((path) => (path.includes("view=completed") ? completed : rows));
  const { getQueryClient } = await import("@asym/database/providers");
  const client = getQueryClient();
  const queryKey = ["missionary", "tasks", "view"];
  const notSetUp = vi.fn<() => void>();
  await renderLoaded(
    <DonorTasks donorId="donor-1" donorName="Dawn" onNotSetUp={notSetUp} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Call partner" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await screen.findByRole("dialog", { name: "Edit Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call after lunch" },
  });

  completed = Response.json(
    { code: "WORKER_RECORD_NOT_SET_UP", error: "Not set up" },
    { status: 409 },
  );
  await act(() =>
    client.refetchQueries({ queryKey: [...queryKey, { view: "completed" }] }),
  );
  await waitFor(() => expect(notSetUp).toHaveBeenCalledWith());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  completed = Response.json({ error: "Busy" }, { status: 503 });
  await act(() => client.refetchQueries({ queryKey }));
  await screen.findByText("Couldn’t load tasks for Dawn.");
  expect(screen.queryByRole("dialog")).toBeNull();

  completed = rows;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Call partner");
  await screen.findByRole("dialog", { name: "Edit Task" });
  expect(screen.getByDisplayValue("Call after lunch")).toBeTruthy();
});

test("reopening a stale completed row sends its own version instead of a newer active row", async () => {
  const error = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => error.mockRestore());
  const initial = completions(7);
  const older = initial[5];

  if (!older) {
    throw new Error("Expected sixth completion");
  }

  const movedVersion = 2;

  const moved: Task = {
    ...older,
    status: "waiting",
    row_version: movedVersion,
  };

  let rows = initial;
  let failContinuation = false;
  const writes: { path: string; body: ReturnType<typeof jsonBody> }[] = [];

  serveTasks(
    (path) => {
      if (failContinuation && path.includes("cursor=")) {
        return Response.json({ error: "Busy" }, { status: 503 });
      }

      return rows;
    },
    (path, init) => {
      const body = jsonBody(init);
      writes.push({ path, body });

      if (body.expectedVersion !== movedVersion) {
        return Response.json(
          {
            code: "task_changed",
            error: "This task was changed in the meantime.",
            task: moved,
          },
          { status: 409 },
        );
      }

      return Response.json({
        rowVersion: movedVersion + 1,
        task: {
          ...moved,
          status: "not_started",
          row_version: movedVersion + 1,
        },
      });
    },
  );

  const { getQueryClient } = await import("@asym/database/providers");
  const client = getQueryClient();
  await renderLoaded(<DonorTasks donorId="donor-1" donorName="Dawn" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Load more tasks: Completed" }),
  );
  await screen.findByText("Completion 6");

  rows = [...initial.slice(0, 5), moved, ...initial.slice(6)];
  await act(() =>
    client.refetchQueries({
      queryKey: ["missionary", "tasks", "view", { view: "open" }],
    }),
  );

  const staleCompletedCheckbox = screen.getByRole("checkbox", {
    name: "Mark Completion 6 complete",
    checked: true,
  });

  await screen.findByRole("checkbox", {
    name: "Mark Completion 6 complete",
    checked: false,
  });

  fireEvent.click(staleCompletedCheckbox);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    path: "/api/missionary/tasks/done-6",
    body: { status: "not_started", expectedVersion: 1 },
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", {
        name: "Mark Completion 6 complete",
        checked: true,
      }),
    ).toBeNull(),
  );
  expect(
    screen.getByRole("checkbox", {
      name: "Mark Completion 6 complete",
      checked: false,
    }),
  ).toBeTruthy();

  failContinuation = true;
  await act(() =>
    client.refetchQueries({ queryKey: ["missionary", "tasks", "view"] }),
  );
  await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Completion 6")).toBeNull();
});
