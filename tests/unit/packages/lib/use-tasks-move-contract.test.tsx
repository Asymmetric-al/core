// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import type { Task, TaskQuery, TaskStatus } from "@asym/lib/hooks/use-tasks";

import { makeTask, serveTaskApi } from "./task-api-server";

type MoveResult = ReturnType<ReturnType<typeof useTasks>["moveTask"]>;

const BOARD: TaskQuery = { view: "board" };

const tasks: Task[] = [
  makeTask({ id: "a", title: "Call Anna", sort_key: 100 }),
  makeTask({ id: "b", title: "Send newsletter", sort_key: 200 }),
  makeTask({ id: "c", status: "waiting", sort_key: 100 }),
  makeTask({ id: "d", status: "waiting", sort_key: 300 }),
];

beforeEach(() => {
  vi.spyOn(toast, "error");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function board(rows: readonly Task[], query = BOARD) {
  const server = serveTaskApi(rows);
  server.holdWrites = true;

  const { result } = renderHook(() => useTasks({ query }), {
    wrapper: QueryProvider,
  });

  await waitFor(() => expect(result.current.loading).toBe(false));

  const column = (status: TaskStatus) =>
    result.current.tasks
      .filter((task) => task.status === status)
      .map(({ id }) => id);

  const total = (status: Exclude<TaskStatus, "deferred">) =>
    result.current.view?.lanes[status]?.total;

  return { server, result, column, total };
}

test.each<{
  name: string;
  status: TaskStatus;
  index: number;
  place: { before_id: string | null; after_id: string | null };
  order: string[];
}>([
  {
    name: "the end of its own column",
    status: "not_started",
    index: 1,
    place: { before_id: "b", after_id: null },
    order: ["b", "a"],
  },
  {
    name: "between two tasks of another column",
    status: "waiting",
    index: 1,
    place: { before_id: "c", after_id: "d" },
    order: ["c", "a", "d"],
  },
  {
    name: "the top of another column",
    status: "waiting",
    index: 0,
    place: { before_id: null, after_id: "c" },
    order: ["a", "c", "d"],
  },
  {
    name: "an empty column",
    status: "in_progress",
    index: 0,
    place: { before_id: null, after_id: null },
    order: ["a"],
  },
])(
  "a move to $name shows at once and sends the shown neighbours, with no client-made sort key",
  async ({ status, index, place, order }) => {
    const { server, result, column, total } = await board(tasks);
    let saved: MoveResult = Promise.resolve(false);
    act(() => {
      saved = result.current.moveTask("a", status, index);
    });
    await waitFor(() => expect(column(status)).toEqual(order));
    await waitFor(() => expect(server.heldWrites).toHaveLength(1));
    expect(server.writes).toEqual([
      {
        method: "PATCH",
        path: "/api/missionary/tasks/a",
        body: { status, place, expectedVersion: 1 },
      },
    ]);

    expect(total("waiting")).toBe(status === "waiting" ? 3 : 2);
    expect(total("not_started")).toBe(status === "not_started" ? 2 : 1);

    server.tasks = tasks.map((task) =>
      task.id === "a" ? { ...task, status, sort_key: 250 } : task,
    );
    await act(async () => {
      server.heldWrites[0]?.answer();
      await expect(saved).resolves.toBe(true);
    });
    await waitFor(() =>
      expect(result.current.tasks.find(({ id }) => id === "a")?.sort_key).toBe(
        250,
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  },
);

test.each(["denied", "network"] as const)(
  "restores both columns without a duplicate toast after a %s save failure",
  async (failure) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, result, column, total } = await board(tasks);
    const shown = result.current.tasks;
    let saved: MoveResult = Promise.resolve(true);
    act(() => {
      saved = result.current.moveTask("a", "waiting", 1);
    });
    await waitFor(() => expect(column("waiting")).toEqual(["c", "a", "d"]));
    await waitFor(() => expect(server.heldWrites).toHaveLength(1));
    server.holdReads = true;
    await act(async () => {
      if (failure === "denied") {
        server.heldWrites[0]?.answer(
          Response.json({ error: "No task access" }, { status: 403 }),
        );
      } else {
        server.heldWrites[0]?.fail(new Error("Network unavailable"));
      }

      await expect(saved).resolves.toMatchObject({ reason: "failed" });
    });
    await waitFor(() => expect(result.current.tasks).toEqual(shown));
    expect(total("not_started")).toBe(2);
    expect(total("waiting")).toBe(2);
    expect(server.writes).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledOnce();
  },
);

test.each([
  ["a task that is not on the board", "missing", "waiting", 0],
  ["a position before the column", "a", "waiting", -1],
  ["a position that is not whole", "a", "waiting", 0.5],
  ["a position past the end", "a", "waiting", 99],
  ["the status that has no column", "a", "deferred", 0],
] as const)(
  "%s is refused without a request or a change",
  async (_name, id, status, index) => {
    const { server, result } = await board(tasks);
    const shown = result.current.tasks;
    await act(async () => {
      await expect(result.current.moveTask(id, status, index)).resolves.toBe(
        false,
      );
    });
    expect(server.writes).toEqual([]);
    expect(result.current.tasks).toEqual(shown);
  },
);

const neighbours = [
  makeTask({ id: "a", title: "Shown a", sort_key: 100, priority: "high" }),
  makeTask({
    id: "h1",
    title: "Hidden h1",
    status: "waiting",
    sort_key: 50,
    task_type: "email",
  }),
  makeTask({
    id: "c",
    title: "Shown c",
    status: "waiting",
    sort_key: 100,
    priority: "high",
  }),
  makeTask({
    id: "h2",
    title: "Hidden h2",
    status: "waiting",
    sort_key: 150,
    task_type: "email",
  }),
  makeTask({
    id: "d",
    title: "Shown d",
    status: "waiting",
    sort_key: 200,
    priority: "high",
  }),
];

test.each<{ filter: string; query: TaskQuery }>([
  { filter: "type", query: { view: "board", type: "call" } },
  { filter: "priority", query: { view: "board", priority: "high" } },
  { filter: "search", query: { view: "board", search: "shown" } },
])(
  "a move on a board narrowed by $filter names only tasks that are shown, so the hidden ones are the server's to place around",
  async ({ query }) => {
    const { server, result, column } = await board(neighbours, query);
    expect(column("waiting")).toEqual(["c", "d"]);
    let saved: MoveResult = Promise.resolve(false);
    act(() => {
      saved = result.current.moveTask("a", "waiting", 1);
    });
    await waitFor(() => expect(column("waiting")).toEqual(["c", "a", "d"]));
    await waitFor(() => expect(server.heldWrites).toHaveLength(1));
    expect(server.writes[0]?.body).toEqual({
      status: "waiting",
      place: { before_id: "c", after_id: "d" },
      expectedVersion: 1,
    });
    await act(async () => {
      server.heldWrites[0]?.answer();
      await saved;
    });
  },
);

test("a move to the end of a column that has more tasks than are loaded names no task after it", async () => {
  const waiting = Array.from({ length: 30 }, (_, index) =>
    makeTask({
      id: `w${String(index).padStart(2, "0")}`,
      status: "waiting",
      sort_key: index,
    }),
  );

  const { server, result, column, total } = await board([
    makeTask({ id: "a" }),
    ...waiting,
  ]);

  expect(column("waiting")).toHaveLength(25);
  expect(total("waiting")).toBe(30);
  let saved: MoveResult = Promise.resolve(false);
  act(() => {
    saved = result.current.moveTask("a", "waiting", 25);
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  expect(server.writes[0]?.body).toEqual({
    status: "waiting",
    place: { before_id: "w24", after_id: null },
    expectedVersion: 1,
  });
  expect(total("waiting")).toBe(31);
  await act(async () => {
    server.heldWrites[0]?.answer();
    await saved;
  });
});

test("a move that can no longer be made writes nothing and still lets the running read finish as a new one", async () => {
  const { server, result, column } = await board(tasks);
  server.holdReads = true;
  let refreshed: Promise<void> | undefined;
  act(() => {
    refreshed = result.current.refresh();
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(1));

  await act(async () => {
    await expect(
      result.current.moveTask("deleted", "waiting", 0),
    ).resolves.toBe(false);
  });

  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  server.tasks = tasks.slice(1);
  server.heldReads[1]?.answer();
  await waitFor(() => expect(column("not_started")).toEqual(["b"]));
  await act(async () => {
    await refreshed;
  });
  expect(server.writes).toEqual([]);
});

test("while several moves are being saved the board is read again once, after the last of them", async () => {
  const { server, result, column } = await board(tasks);
  const reads = server.reads.length;
  const saves: MoveResult[] = [];
  act(() => {
    saves.push(result.current.moveTask("a", "in_progress", 0));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    saves.push(result.current.moveTask("b", "in_progress", 1));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(2));
  const [first, second] = server.heldWrites;
  assert.isDefined(first);
  assert.isDefined(second);
  await act(async () => {
    first.answer();
    await saves[0];
  });
  expect(server.reads).toHaveLength(reads);
  expect(column("in_progress")).toEqual(["a", "b"]);
  server.tasks = tasks.map((task) =>
    task.id === "a" || task.id === "b"
      ? { ...task, status: "in_progress" }
      : task,
  );
  await act(async () => {
    second.answer();
    await saves[1];
  });
  await waitFor(() => expect(server.reads).toHaveLength(reads + 1));
  await waitFor(() => expect(column("in_progress")).toEqual(["a", "b"]));
});
