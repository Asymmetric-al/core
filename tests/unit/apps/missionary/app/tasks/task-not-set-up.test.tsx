// @vitest-environment jsdom

import {
  act,
  renderHook,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

import TasksPage, {
  TasksPageView,
  useTasksPageView,
} from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";

import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks";

import {
  renderLoaded,
  renderWithQueries,
  taskReadsAnswered,
} from "../../task-server";
import { serveTasks, taskList } from "./task-requests";
import type { TaskAnswer } from "./task-requests";

const task: Task = {
  id: "task-unset-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
};

function ShownPage({ source }: { source: ReturnType<typeof useTasks> }) {
  return <TasksPageView source={source} page={useTasksPageView()} />;
}

function readTasks() {
  return renderHook(() => useTasks(), { wrapper: QueryProvider });
}

async function readLoadedTasks() {
  const hook = readTasks();
  await taskReadsAnswered();

  return hook;
}

function refusal() {
  return Response.json(
    { error: "Not set up", code: "WORKER_RECORD_NOT_SET_UP" },
    { status: 409 },
  );
}

async function openPage() {
  const read = vi.fn<() => TaskAnswer>(() => taskList([task]));
  serveTasks(read, (path, init) => {
    if (
      path === `/api/missionary/tasks/${task.id}` &&
      init.method === "DELETE"
    ) {
      return refusal();
    }

    throw new Error(`Unexpected task write ${path}`);
  });
  await renderLoaded(<TasksPage />);
  expect(read).toHaveBeenCalledOnce();

  return async () => {
    read.mockImplementationOnce(refusal);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Refresh tasks", hidden: true }),
      );
    });
  };
}

async function recover() {
  await act(async () => {
    fireEvent.focus(window);
  });
}

function startFirstRead() {
  const first = Promise.withResolvers<TaskAnswer>();

  const read = vi
    .fn<() => Promise<TaskAnswer> | TaskAnswer>(() => taskList([task]))
    .mockReturnValueOnce(first.promise);

  serveTasks(read);

  return { first, read };
}

afterEach(cleanup);

test("shows the notice in place of a Tasks page in use, gives it focus, and keeps the page mounted under it, so nothing typed there is lost (WP7 1d, issue 2835 items 2 and 4; red: the page unmounts and the notice takes no focus)", async () => {
  serveTasks(() => taskList([task]));
  const { result } = await readLoadedTasks();
  const page = renderWithQueries(<ShownPage source={result.current} />);
  expect(screen.getAllByText("Call partner").length).toBeGreaterThan(0);
  act(() => result.current.markNotSetUp());
  page.rerender(<ShownPage source={result.current} />);
  const notice = await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(document.activeElement).toBe(notice));
  const kept = screen.getAllByText("Call partner");
  expect(kept.every((node) => node.closest("[hidden]") !== null)).toBe(true);
});

const titleValue = () => {
  const title = screen.getByRole("textbox", { name: /Title/ });
  assert.instanceOf(title, HTMLInputElement);

  return title.value;
};

test("2884 F5: the first read refused while Add task is open hides the dialog under the notice and keeps the typed title for when the page comes back (red: the page unmounted and the title was lost)", async () => {
  const { first, read } = startFirstRead();
  renderWithQueries(<TasksPage />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  await screen.findByRole("dialog", { name: "Create Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Typed while loading" },
  });
  await act(async () => first.resolve(refusal()));
  await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await recover();
  await screen.findByRole("dialog", { name: "Create Task" });
  expect(titleValue()).toBe("Typed while loading");
});

test("2884 F5: under the notice the edit dialog is out of the accessibility tree, and when the page comes back it is the same task with what was typed (red: the edit dialog stayed open over the notice)", async () => {
  const refuse = await openPage();
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Call partner" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit task" }));
  await screen.findByRole("dialog", { name: "Edit Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call the Lees" },
  });
  await refuse();
  await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await recover();
  await screen.findByRole("dialog", { name: "Edit Task" });
  expect(titleValue()).toBe("Call the Lees");
});

test("2884 F8: a refusal on the first load is carried by one status region that was on the page before its text changed (red: the region was replaced, already holding its text)", async () => {
  const { first, read } = startFirstRead();
  const { result } = readTasks();
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(result.current.loading).toBe(true);
  const page = renderWithQueries(<ShownPage source={result.current} />);

  const region = screen.getByTestId("worker-record-status");
  expect(region.textContent).toBe("");
  await act(async () => first.resolve(refusal()));
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  page.rerender(<ShownPage source={result.current} />);
  await screen.findByTestId("worker-record-not-set-up");
  expect(screen.getByTestId("worker-record-status")).toBe(region);
  expect(region.textContent).not.toBe("");
  expect(screen.getAllByTestId("worker-record-status")).toHaveLength(1);
});

test("2884 F8: when the notice replaces a page in use, the notice takes focus and the status region says nothing, so the sentence is said once", async () => {
  const refuse = await openPage();
  const region = screen.getByTestId("worker-record-status");
  await refuse();
  const notice = await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(document.activeElement).toBe(notice));
  expect(screen.getByTestId("worker-record-status")).toBe(region);
  expect(region.textContent).toBe("");
});

async function openDelete() {
  fireEvent.click(screen.getByLabelText("List view"));

  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Call partner" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete task" }));
  await screen.findByRole("alertdialog");
}

test("pauses an edit when the session becomes unavailable and keeps the title for recovery", async () => {
  serveTasks(() => taskList([task]));
  const { result } = await readLoadedTasks();
  const page = renderWithQueries(<ShownPage source={result.current} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Call partner" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit task" }));
  await screen.findByRole("dialog", { name: "Edit Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call the Lees" },
  });

  page.rerender(
    <ShownPage
      source={{ ...result.current, unavailable: true, sessionReadFailed: true }}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  page.rerender(<ShownPage source={result.current} />);
  await screen.findByRole("dialog", { name: "Edit Task" });
  expect(titleValue()).toBe("Call the Lees");
});

test("hides the delete confirmation while the session is unavailable", async () => {
  serveTasks(() => taskList([task]));
  const { result } = await readLoadedTasks();
  const page = renderWithQueries(<ShownPage source={result.current} />);
  await openDelete();

  page.rerender(
    <ShownPage source={{ ...result.current, unavailable: true }} />,
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
  expect(
    screen.getByText("Your tasks are unavailable in this account."),
  ).toBeTruthy();
});

test("2884 F8: a delete refused as not set up leaves no stale delete error behind (red: the error came back with the page)", async () => {
  await openPage();
  await openDelete();
  fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
  await screen.findByTestId("worker-record-not-set-up");
  await recover();
  await screen.findByText("Call partner");
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(
    screen.queryByText("Could not delete this task. Please try again."),
  ).toBeNull();
});

test("the mounted Tasks page stays loading through the session check and announces a first-read refusal, with no empty page in between (AL-3338 UI-010; was: the session check exposed an empty page)", async () => {
  const { first, read } = startFirstRead();
  const page = renderWithQueries(<TasksPage />);
  const region = screen.getByTestId("worker-record-status");
  expect(region.textContent).toBe("");
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(screen.queryByText("No tasks yet")).toBeNull();
  await act(async () => first.resolve(refusal()));
  const notice = await screen.findByTestId("worker-record-not-set-up");
  expect(document.activeElement).not.toBe(notice);
  expect(screen.getByTestId("worker-record-status")).toBe(region);
  expect(region.textContent).not.toBe("");
  expect(page.getAllByTestId("worker-record-status")).toHaveLength(1);
});
