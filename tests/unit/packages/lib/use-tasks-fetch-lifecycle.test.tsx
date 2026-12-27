// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { useDonorTasks, useTasks } from "@asym/lib/hooks/use-tasks";
import {
  isTaskCountsRead,
  taskCountsAnswer,
  taskViewAnswer,
} from "../../apps/missionary/task-server";
import { makeTask, serveTaskApi } from "./task-api-server";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("task fetch result lifecycle", () => {
  it("clears loading and exposes a network rejection through the non-throwing result boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveTaskApi().read = () => {
      throw new Error("network unavailable");
    };

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toContain("network unavailable");
    expect(result.current.tasks).toEqual([]);
  });

  it("clears loading for HTTP failures and preserves their readable error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveTaskApi().read = () =>
      Response.json(
        { error: "No task access" },
        {
          status: 403,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      );

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("No task access");
  });

  it("keeps the loaded tasks on a transient 500 refresh and exposes refreshError instead of blocking error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const task = makeTask({ id: "t1", title: "Call Dawn" });
    const server = serveTaskApi([task]);

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    expect(result.current.error).toBeNull();

    server.read = () =>
      Response.json({ error: "Server error" }, { status: 500 });

    await act(async () => {
      await getQueryClient().refetchQueries({
        queryKey: ["missionary", "tasks"],
      });
    });

    await waitFor(() =>
      expect(result.current.refreshError ?? null).not.toBeNull(),
    );
    expect(result.current.error).toBeNull();
    expect(result.current.tasks).toHaveLength(1);
  });

  it("flags a stale count even when the task list is current and clears the notice on recovery", async () => {
    const task = makeTask({ id: "t1", title: "Call Dawn" });
    const server = serveTaskApi([task]);
    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.counts).toBeTypeOf("object"));
    const counts = result.current.counts;
    server.read = (path) =>
      isTaskCountsRead(path, "GET")
        ? Response.json({ error: "Counts unavailable" }, { status: 500 })
        : taskViewAnswer(path, [task]);

    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() =>
      expect(result.current.refreshError).toBe("Counts unavailable"),
    );
    expect(result.current.error).toBeNull();
    expect(result.current.tasks).toHaveLength(1);
    expect(result.current.counts).toEqual(counts);

    server.read = undefined;
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.refreshError).toBeNull());
    expect(result.current.counts).toEqual(counts);
  });

  it("withdraws refused counts before a later outage can hide the refusal", async () => {
    const server = serveTaskApi([makeTask({ id: "t1" })]);
    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.counts).toBeTypeOf("object"));
    const reads = server.counts.length;
    server.read = (path) =>
      isTaskCountsRead(path, "GET")
        ? Response.json(
            { error: "No task counts" },
            { status: server.counts.length === reads + 1 ? 403 : 500 },
          )
        : taskViewAnswer(path, server.tasks);

    const refreshCounts = () =>
      getQueryClient().refetchQueries({
        queryKey: ["missionary", "tasks", "counts"],
      });

    await act(refreshCounts);
    expect(server.counts).toHaveLength(reads + 1);
    await waitFor(() => expect(result.current.counts).toBe("not_allowed"));

    await act(refreshCounts);
    await waitFor(() => expect(result.current.counts).toBe("unavailable"));
    expect(result.current.refreshError).toBeNull();
    expect(result.current.tasks).toHaveLength(1);
  });

  it("keeps the task refresh warning through failed and successful pagination", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const rows = Array.from({ length: 51 }, (_, i) =>
      makeTask({ id: String(i), sort_key: i }),
    );

    const server = serveTaskApi(rows);

    const { result } = renderHook(() => useTasks({ query: { view: "open" } }), {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(result.current.tasks).toHaveLength(50));
    server.read = (path) =>
      isTaskCountsRead(path, "GET")
        ? taskCountsAnswer(path, rows)
        : Response.json({ error: "Refresh failed" }, { status: 500 });

    await act(() => result.current.refresh());
    await waitFor(() =>
      expect(result.current.refreshError).toBe("Refresh failed"),
    );

    await act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.view?.lanes.list?.more).toBe("failed"),
    );
    expect(result.current.refreshError).toBe("Refresh failed");

    server.read = undefined;
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(51));
    expect(result.current.refreshError).toBe("Refresh failed");

    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshError).toBeNull());
  });

  it("clears the tasks and surfaces error on a 403 refusal", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const task = makeTask({ id: "t1", title: "Call Dawn" });
    const server = serveTaskApi([task]);

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));

    server.read = () =>
      Response.json({ error: "No task access" }, { status: 403 });

    await act(async () => {
      await getQueryClient().refetchQueries({
        queryKey: ["missionary", "tasks"],
      });
    });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.refreshError ?? null).toBeNull();
  });

  it("keeps a first-load 500 on completed donor tasks blocking even when open tasks loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const task = makeTask({
      id: "t-open",
      title: "Call Dawn",
      donor_id: "donor-1",
    });

    const server = serveTaskApi([task]);

    server.read = (path) => {
      if (isTaskCountsRead(path, "GET")) {
        return taskCountsAnswer(path, [task]);
      }

      if (path.includes("view=completed")) {
        return Response.json(
          { error: "Completed view failed" },
          { status: 500 },
        );
      }

      return taskViewAnswer(path, [task]);
    };

    const { result } = renderHook(() => useDonorTasks({ donorId: "donor-1" }), {
      wrapper: QueryProvider,
    });

    await waitFor(() =>
      expect(result.current.error).toBe("Completed view failed"),
    );
    expect(result.current.refreshError ?? null).toBeNull();
    expect(result.current.open?.tasks).toHaveLength(1);
  });
});
