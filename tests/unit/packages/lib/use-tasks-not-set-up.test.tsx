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
