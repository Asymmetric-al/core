// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";

import { useTasks, type Task } from "@asym/lib/hooks/use-tasks";

vi.mock("../../../../packages/lib/hooks/use-auth", () => ({
  useAuth: () => ({ profile: { id: "missionary-test" } }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TASK: Task = {
  id: "task-unset",
  missionary_id: "missionary-test",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
};

it("a task change or removal that meets the not-set-up answer turns the page to the notice, with no toast (WP7 1d, issue 2835 item 2; red: the 409's text toasted and the page stays)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? Response.json({ tasks: [TASK] })
        : Response.json(
            {
              error:
                "Your sign-in isn’t connected to a worker record in this organization yet.",
              code: "WORKER_RECORD_NOT_SET_UP",
            },
            { status: 409 },
          ),
    ),
  );
  for (const change of [
    (view: ReturnType<typeof useTasks>) => view.completeTask(TASK.id),
    (view: ReturnType<typeof useTasks>) => view.reopenTask(TASK.id),
    (view: ReturnType<typeof useTasks>) => view.deleteTask(TASK.id),
    (view: ReturnType<typeof useTasks>) =>
      view.updateTask(TASK.id, { title: "Call partner again" }),
    (view: ReturnType<typeof useTasks>) =>
      view.moveTask(TASK.id, "in_progress", 0),
  ]) {
    vi.mocked(toast.error).mockClear();
    const { result, unmount } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    await act(async () => {
      await change(result.current);
    });
    expect(result.current.notSetUp).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
    unmount();
  }
});

const NOT_SET_UP = () =>
  Response.json(
    {
      error:
        "Your sign-in isn’t connected to a worker record in this organization yet.",
      code: "WORKER_RECORD_NOT_SET_UP",
    },
    { status: 409 },
  );

it("WP7 1e, issue 2835 point 2: a read that started before a refusal does not clear the notice when it finishes after it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const pending: Array<() => void> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          if ((init?.method ?? "GET") === "GET")
            pending.push(() => resolve(Response.json({ tasks: [TASK] })));
          else resolve(NOT_SET_UP());
        }),
    ),
  );
  const { result } = renderHook(() => useTasks());
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () => {
    await result.current.deleteTask(TASK.id);
  });
  expect(result.current.notSetUp).toBe(true);
  await act(async () => {
    pending[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(result.current.notSetUp).toBe(true);
});

it("WP7 1e, issue 2835 point 2: under the notice the page asks again by itself when the window is focused, and comes back in the same mount once the record is repaired", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let repaired = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      repaired ? Response.json({ tasks: [TASK] }) : NOT_SET_UP(),
    ),
  );
  const { result } = renderHook(() => useTasks());
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  repaired = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const calls = vi.mocked(globalThis.fetch).mock.calls;
  expect(
    new Headers(calls[0]?.[1]?.headers).get("x-asym-background"),
  ).toBeNull();
  expect(new Headers(calls.at(-1)?.[1]?.headers).get("x-asym-background")).toBe(
    "1",
  );
  await waitFor(() => expect(result.current.notSetUp).toBe(false));
  expect(result.current.tasks).toHaveLength(1);
});

it("WP7 1e fix round F3: a poll that fails for another reason keeps the notice; only a read that succeeds clears it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let answer: "refused" | "failed" | "ok" = "refused";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      answer === "refused"
        ? NOT_SET_UP()
        : answer === "failed"
          ? Response.json({ error: "unavailable" }, { status: 500 })
          : Response.json({ tasks: [TASK] }),
    ),
  );
  const { result } = renderHook(() => useTasks());
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  answer = "failed";
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.notSetUp).toBe(true);
  answer = "ok";
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(result.current.notSetUp).toBe(false));
});

it("WP7 1e fix round F6: a tasks list told not to ask again does not ask while its notice shows", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetch = vi.fn(async () => NOT_SET_UP());
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useTasks({ askAgain: false }));
  await waitFor(() => expect(result.current.notSetUp).toBe(true));
  const asked = fetch.mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(fetch.mock.calls.length).toBe(asked);
});
