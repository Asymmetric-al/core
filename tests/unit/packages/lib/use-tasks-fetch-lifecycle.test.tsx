// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  useDonorTasks,
  useTaskCounts,
  useTasks,
} from "@asym/lib/hooks/use-tasks";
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

  it("hides loaded tasks and exposes blocking error on a transient 500 refresh (REQ28-Q08)", async () => {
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

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.refreshError).toBeNull();
    expect(result.current.tasks).toEqual([]);
    expect(result.current.view).toBeUndefined();
  });

  it("marks counts unavailable when a counts refresh fails and restores them on recovery (REQ28-Q08)", async () => {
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
    await waitFor(() => expect(result.current.counts).toBe("unavailable"));
    expect(result.current.error).toBeNull();
    expect(result.current.refreshError).toBeNull();
    expect(result.current.tasks).toHaveLength(1);

    server.read = undefined;
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.counts).toEqual(counts));
    expect(result.current.refreshError).toBeNull();
  });

  it.each([
    { reader: "useTaskCounts", useCounts: () => useTaskCounts() },
    { reader: "useTasks", useCounts: () => useTasks().counts },
  ])(
    "$reader hides cached counts during a resumed retry and across remount until a fresh answer (REQ28-Q08)",
    async ({ useCounts }) => {
      const task = makeTask({ id: "t1" });
      const server = serveTaskApi([task]);
      const mount = () => renderHook(useCounts, { wrapper: QueryProvider });
      const first = mount();
      await waitFor(() =>
        expect(first.result.current).toMatchObject({
          by_status: { not_started: 1 },
        }),
      );

      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");

      server.read = (path) =>
        isTaskCountsRead(path)
          ? Response.json({ error: "Counts unavailable" }, { status: 503 })
          : taskViewAnswer(path, server.tasks);

      const refresh = getQueryClient().refetchQueries({
        queryKey: ["missionary", "tasks", "counts"],
      });

      await waitFor(() => expect(first.result.current).toBe("unavailable"));

      server.read = undefined;
      server.holdCounts = true;
      visibility.mockReturnValue("visible");
      act(() => {
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(server.heldCounts).toHaveLength(1));
      first.rerender();
      expect.soft(["loading", "unavailable"]).toContain(first.result.current);

      first.unmount();
      await refresh;
      const next = mount();
      await waitFor(() => expect(server.heldCounts).toHaveLength(2));
      expect.soft(["loading", "unavailable"]).toContain(next.result.current);

      server.tasks = [task, makeTask({ id: "t2" })];
      server.heldCounts[1]?.answer();
      await waitFor(() =>
        expect(next.result.current).toMatchObject({
          by_status: { not_started: 2 },
        }),
      );
    },
  );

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

  it("blocks stale tasks on a 500 refresh and restores pagination after recovery (REQ28-Q08)", async () => {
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
    await waitFor(() => expect(result.current.error).toBe("Refresh failed"));
    expect(result.current.refreshError).toBeNull();
    expect(result.current.tasks).toEqual([]);
    expect(result.current.view).toBeUndefined();

    server.read = undefined;
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.tasks).toHaveLength(50);

    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(51));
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
    expect(result.current.refreshError).toBeNull();
    expect(result.current.open).toBeUndefined();
    expect(result.current.completed).toBeUndefined();
  });
});
