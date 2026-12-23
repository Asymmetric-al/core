// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, test, vi } from "vitest";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import { makeTask, serveTaskApi, WORKER_REFUSED } from "./task-api-server";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TASK = makeTask({ id: "task-unset", title: "Call partner" });

function renderTasks() {
  return renderHook(() => useTasks(), { wrapper: QueryProvider });
}

test("a task change or removal that meets the not-set-up answer turns the page to the notice, with no toast (WP7 1d, issue 2835 item 2; red: the 409's text toasted and the page stays)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  serveTaskApi([TASK]).write = WORKER_REFUSED;

  for (const change of [
    (view: ReturnType<typeof useTasks>) => view.completeTask(TASK.id),
    (view: ReturnType<typeof useTasks>) => view.reopenTask(TASK.id),
    (view: ReturnType<typeof useTasks>) => view.deleteTask(TASK.id),
    (view: ReturnType<typeof useTasks>) =>
      view.moveTask(TASK.id, "in_progress", 0),
  ]) {
    const toastError = vi.spyOn(toast, "error");
    toastError.mockClear();
    getQueryClient().clear();
    const { result, unmount } = renderTasks();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    await act(async () => {
      await change(result.current);
    });
    expect(result.current.notSetUp).toBe(true);
    expect(toastError).not.toHaveBeenCalled();
    unmount();
  }
});

test("WP7 1e, issue 2835 point 2: a read that started before a refusal does not clear the notice when it finishes after it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = serveTaskApi([TASK]);
  server.write = WORKER_REFUSED;
  server.holdReads = true;
  const { result } = renderTasks();
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  await act(async () => {
    await result.current.deleteTask(TASK.id);
  });
  expect(result.current.notSetUp).toBe(true);
  await act(async () => {
    server.heldReads[0]?.answer();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
  expect(result.current.notSetUp).toBe(true);
});

test("a change refused after the tasks were read again still turns the page to the notice", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = serveTaskApi([TASK]);
  const { result } = renderTasks();
  await waitFor(() => expect(result.current.tasks).toHaveLength(1));
  server.holdWrites = true;
  let done = Promise.resolve(true);
  act(() => {
    done = result.current.completeTask(TASK.id);
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  await act(() => result.current.refresh());
  await act(async () => {
    server.heldWrites[0]?.answer(WORKER_REFUSED());
    await done;
  });
  expect(result.current.notSetUp).toBe(true);
  await act(() => result.current.refresh());
  expect(result.current.notSetUp).toBe(false);
});

test("WP7 1e, issue 2835 point 2: under the notice the page asks again by itself when the window is focused, and comes back in the same mount once the record is repaired", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = serveTaskApi([TASK]);
  server.read = WORKER_REFUSED;
  const { result } = renderTasks();
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  server.read = undefined;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  await waitFor(() => expect(result.current.notSetUp).toBe(false));
  expect(result.current.tasks).toHaveLength(1);
});

test("WP7 1e fix round F3: a poll that fails for another reason keeps the notice; only a read that succeeds clears it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = serveTaskApi([TASK]);
  server.read = WORKER_REFUSED;
  const { result } = renderTasks();
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  server.read = () => Response.json({ error: "unavailable" }, { status: 500 });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.notSetUp).toBe(true);
  server.read = undefined;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  await waitFor(() => expect(result.current.notSetUp).toBe(false));
});

test("WP7 1e fix round F6: a tasks list told not to ask again does not ask while its notice shows", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = serveTaskApi();
  server.read = WORKER_REFUSED;

  const { result } = renderHook(() => useTasks({ askAgain: false }), {
    wrapper: QueryProvider,
  });

  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  const asked = server.reads.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  expect(server.reads).toHaveLength(asked);
});
