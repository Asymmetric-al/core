// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import { useMissionaryTaskCache } from "@asym/database/hooks";
import { QueryProvider } from "@asym/database/providers";
import { useDonorTasks, useTaskCounts, useTasks } from "@asym/lib/hooks";
import type { TaskQuery } from "@asym/lib/hooks/use-tasks";

import { makeTask, serveTaskApi } from "./task-api-server";

const created = makeTask({
  id: "created-task",
  donor_id: "donor-fixture",
  title: "Call partner",
});

const OPEN: TaskQuery = { view: "open" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(toast, "error");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderOpen() {
  return renderHook(() => useTasks({ query: OPEN }), {
    wrapper: QueryProvider,
  });
}

function pause() {
  return act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, 20);
      }),
  );
}

function failure(error: string) {
  return Response.json(
    { error },
    { status: 500, headers: { "content-type": "text/plain;charset=UTF-8" } },
  );
}

test("keeps every field of a task on read, and an unreadable acknowledgement does not count as a delete", async () => {
  const task = {
    ...created,
    sort_key: 0,
    description: "",
    notes: null,
    donor: {
      id: "donor-fixture",
      name: "",
      email: null,
      avatar_url: null,
      extra: "kept",
    },
    metadata: { attempts: 0 },
  };

  const server = serveTaskApi([task]);
  const { result } = renderOpen();
  await waitFor(() => expect(result.current.tasks).toStrictEqual([task]));
  server.write = () => new Response("unfinished", { status: 200 });
  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toMatchObject({
      reason: "failed",
    });
  });
  await pause();
  expect(result.current.tasks).toStrictEqual([task]);
  server.write = () => {
    server.tasks = [];

    return Response.json(false);
  };

  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toBe(true);
  });
  await waitFor(() => expect(result.current.tasks).toStrictEqual([]));
});

test("a refresh after a save replaces the first read that is still running, whichever answers last", async () => {
  const server = serveTaskApi();
  server.holdReads = true;
  const { result } = renderOpen();
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  let refresh = Promise.resolve();
  act(() => {
    refresh = result.current.refresh();
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  const [older, newer] = server.heldReads;
  assert.isDefined(older);
  assert.isDefined(newer);
  server.tasks = [created];
  await act(async () => {
    newer.answer();
    await refresh;
  });
  server.tasks = [];
  older.answer();
  await pause();
  expect(result.current.tasks.map(({ id }) => id)).toEqual(["created-task"]);
  expect(result.current.loading).toBe(false);
  expect(result.current.error).toBeNull();
});

test("an older failure does not show while the newest refresh is still running", async () => {
  const server = serveTaskApi([created]);
  server.holdReads = true;
  const { result } = renderOpen();
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  let refresh = Promise.resolve();
  act(() => {
    refresh = result.current.refresh();
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  const [older, newer] = server.heldReads;
  assert.isDefined(older);
  assert.isDefined(newer);
  older.answer(failure("Older failure"));
  await pause();
  expect(result.current.loading).toBe(true);
  expect(result.current.error).toBeNull();
  await act(async () => {
    newer.answer();
    await refresh;
  });
  await waitFor(() =>
    expect(result.current.tasks.map(({ id }) => id)).toEqual(["created-task"]),
  );
  expect(result.current.loading).toBe(false);
});

test("the newest error stays when an older read succeeds after it", async () => {
  const server = serveTaskApi([created]);
  server.holdReads = true;
  const { result } = renderOpen();
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  let refresh = Promise.resolve();
  act(() => {
    refresh = result.current.refresh();
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  const [older, newer] = server.heldReads;
  assert.isDefined(older);
  assert.isDefined(newer);
  await act(async () => {
    newer.answer(failure("Current failure"));
    await refresh;
  });
  older.answer();
  await pause();
  expect(result.current.tasks).toEqual([]);
  expect(result.current.error).toBe("Current failure");
  expect(result.current.loading).toBe(false);
});

test("a late answer for a view that was left never replaces the view on screen", async () => {
  const server = serveTaskApi([
    created,
    makeTask({ id: "done", status: "completed" }),
  ]);

  server.holdReads = true;

  const { result, rerender } = renderHook(
    ({ query }: { query: TaskQuery }) => useTasks({ query }),
    { wrapper: QueryProvider, initialProps: { query: OPEN } },
  );

  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  rerender({ query: { view: "completed" } });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  const [open, completed] = server.heldReads;
  assert.isDefined(open);
  assert.isDefined(completed);
  expect(open.signal?.aborted).toBe(true);
  completed.answer();
  await waitFor(() =>
    expect(result.current.tasks.map(({ id }) => id)).toEqual(["done"]),
  );
  open.answer();
  await pause();
  expect(result.current.tasks.map(({ id }) => id)).toEqual(["done"]);
});

test("a late answer for earlier search words never replaces the rows for the newer words", async () => {
  const server = serveTaskApi([
    makeTask({ id: "anna", title: "Call Anna" }),
    makeTask({ id: "ann-lee", title: "Call Ann Lee" }),
  ]);

  const { result, rerender } = renderHook(
    ({ search }: Pick<TaskQuery, "search">) =>
      useTasks({ query: { view: "open", search } }),
    { wrapper: QueryProvider, initialProps: {} },
  );

  await waitFor(() => expect(result.current.tasks).toHaveLength(2));
  server.holdReads = true;
  rerender({ search: "ann" });
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  expect(result.current.changing).toBe(true);
  expect(result.current.tasks).toHaveLength(2);
  rerender({ search: "anna" });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  server.heldReads[1]?.answer();
  await waitFor(() =>
    expect(result.current.tasks.map(({ id }) => id)).toEqual(["anna"]),
  );
  server.heldReads[0]?.answer();
  await pause();
  expect(result.current.tasks.map(({ id }) => id)).toEqual(["anna"]);
  expect(result.current.changing).toBe(false);
});

test("a read that was running when a task was completed cannot bring the task back", async () => {
  const server = serveTaskApi([created]);
  const { result } = renderOpen();
  await waitFor(() => expect(result.current.tasks).toHaveLength(1));
  server.holdReads = true;
  act(() => {
    result.current.refresh().catch(() => undefined);
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(1));
  await act(async () => {
    await expect(result.current.completeTask(created.id)).resolves.toBe(true);
  });
  await waitFor(() => expect(result.current.tasks).toEqual([]));
  server.heldReads[0]?.answer();
  await pause();
  expect(result.current.tasks).toEqual([]);
});

test("a partner's tasks are asked for by partner: the open list, the last completed ones and the counts", async () => {
  const server = serveTaskApi([
    created,
    makeTask({ id: "other", donor_id: "someone-else" }),
  ]);

  const { result } = renderHook(
    () => useDonorTasks({ donorId: "donor-fixture" }),
    { wrapper: QueryProvider },
  );

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.open?.tasks.map(({ id }) => id)).toEqual([
    "created-task",
  ]);
  expect(server.reads).toEqual([
    "/api/missionary/tasks?view=open&limit=50&donorId=donor-fixture",
    "/api/missionary/tasks?view=completed&limit=5&donorId=donor-fixture",
  ]);
  expect(server.counts[0]).toContain("donorId=donor-fixture");
});

test("counts a task against the person's own day, and against the new day after their midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 1, 23, 59, 59));

  const server = serveTaskApi([
    { ...created, due_date: new Date(2026, 10, 1, 13).toISOString() },
  ]);

  const { result } = renderHook(() => useTaskCounts(), {
    wrapper: QueryProvider,
  });

  await waitFor(() =>
    expect(result.current).toMatchObject({ due_today: 1, overdue: 0 }),
  );
  vi.setSystemTime(new Date(2026, 10, 2, 0, 0, 1));
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() =>
    expect(result.current).toMatchObject({ due_today: 0, overdue: 1 }),
  );
  const asked = new URL(server.counts.at(-1) ?? "", "https://core.test");
  expect(asked.searchParams.get("dayStart")).toBe(
    new Date(2026, 10, 2).toISOString(),
  );
  expect(asked.searchParams.get("dayEnd")).toBe(
    new Date(2026, 10, 3).toISOString(),
  );
});

test("a reader that is switched off does not break the count for one that is on", async () => {
  const server = serveTaskApi([created]);

  const { result } = renderHook(
    () => ({
      shown: useTaskCounts(),
      off: useTaskCounts({ enabled: false }),
      cache: useMissionaryTaskCache(),
    }),
    { wrapper: QueryProvider },
  );

  await waitFor(() =>
    expect(result.current.shown).toMatchObject({
      by_status: { not_started: 1 },
    }),
  );
  server.tasks = [];
  await act(async () => {
    await result.current.cache.readAgain();
  });
  await waitFor(() =>
    expect(result.current.shown).toMatchObject({
      by_status: { not_started: 0 },
    }),
  );
  expect(console.error).not.toHaveBeenCalled();
});
