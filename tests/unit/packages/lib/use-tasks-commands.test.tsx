// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import type { Task, TaskQuery } from "@asym/lib/hooks/use-tasks";

import { makeTask, serveTaskApi } from "./task-api-server";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const CHANGED =
  "This task was changed in the meantime. Nothing of yours was saved.";

const UNKNOWN =
  "We couldn’t tell whether this was saved. Try again: it won’t be saved twice.";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "success");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const OPEN: TaskQuery = { view: "open" };
const BOARD: TaskQuery = { view: "board" };

async function shown(rows: Task[], query = OPEN) {
  const server = serveTaskApi(rows);

  const { result } = renderHook(() => useTasks({ query }), {
    wrapper: QueryProvider,
  });

  await waitFor(() =>
    expect(result.current.tasks).toHaveLength(server.tasks.length),
  );

  return { server, result };
}

const saved = (task: Task) => Response.json({ task });

const changed = (task: Task) =>
  Response.json(
    { code: "task_changed", error: CHANGED, task },
    { status: 409 },
  );

test("sends the key and the version again after a lost answer, and a new key for the next action", async () => {
  const task = makeTask({ id: "lost", row_version: 3 });
  const { server, result } = await shown([task]);
  server.write = () => {
    throw new TypeError("Failed to fetch");
  };

  await act(async () => {
    await expect(result.current.completeTask("lost")).resolves.toBe(false);
  });
  expect(toast.error).toHaveBeenLastCalledWith(UNKNOWN);

  server.write = () => Response.json({ error: "Not now" }, { status: 503 });
  await act(async () => {
    await expect(result.current.completeTask("lost")).resolves.toBe(false);
  });

  server.write = () =>
    saved({
      ...task,
      status: "completed",
      row_version: 4,
      completed_at: "2026-12-01T08:00:00Z",
    });
  await act(async () => {
    await expect(result.current.completeTask("lost")).resolves.toBe(true);
  });

  expect(server.writes.map(({ body }) => body)).toEqual(
    Array.from({ length: 3 }, () => ({
      status: "completed",
      expectedVersion: 3,
    })),
  );
  expect(server.keys[0]).toMatch(UUID);
  expect(new Set(server.keys).size).toBe(1);

  await waitFor(() => expect(result.current.tasks).toHaveLength(1));
  await act(async () => {
    await expect(result.current.completeTask("lost")).resolves.toBe(true);
  });
  expect(new Set(server.keys).size).toBe(2);
});

test("sends one request for a double click", async () => {
  const { server, result } = await shown([makeTask({ id: "twice" })]);
  server.holdWrites = true;
  const answers: Promise<boolean>[] = [];
  act(() => {
    answers.push(
      result.current.completeTask("twice"),
      result.current.completeTask("twice"),
    );
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  await act(async () => {
    server.heldWrites[0]?.answer();
    await expect(Promise.all(answers)).resolves.toEqual([true, true]);
  });
  expect(server.writes).toHaveLength(1);
  expect(toast.success).toHaveBeenCalledOnce();
});

test("says a task was changed in the meantime, shows the newest version, and acts on that one next", async () => {
  const { server, result } = await shown([makeTask({ id: "stale" })]);

  const newest = makeTask({
    id: "stale",
    title: "Newer title",
    row_version: 5,
  });

  server.tasks = [newest];
  server.write = () => changed(newest);

  await act(async () => {
    await expect(result.current.completeTask("stale")).resolves.toBe(false);
  });
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(CHANGED);
  await waitFor(() =>
    expect(result.current.tasks[0]).toMatchObject({ title: "Newer title" }),
  );

  await act(async () => {
    await expect(result.current.deleteTask("stale")).resolves.toBe("changed");
  });
  expect(server.writes.map(({ body }) => body)).toEqual([
    { status: "completed", expectedVersion: 1 },
    { expectedVersion: 5 },
  ]);
  expect(new Set(server.keys).size).toBe(2);
});

test("a second move of a task waits for the first and builds on what it stored", async () => {
  const task = makeTask({ id: "moved" });
  const { server, result } = await shown([task], BOARD);
  server.holdWrites = true;
  const moves: Promise<boolean | "changed">[] = [];
  act(() => {
    moves.push(result.current.moveTask("moved", "waiting", 0));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    moves.push(result.current.moveTask("moved", "in_progress", 0));
  });
  await waitFor(() =>
    expect(result.current.tasks[0]?.status).toBe("in_progress"),
  );
  expect(server.heldWrites).toHaveLength(1);
  await act(async () => {
    server.heldWrites[0]?.answer(saved({ ...task, row_version: 2 }));
    await moves[0];
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(2));
  expect(server.writes.map(({ body }) => body)).toMatchObject([
    { status: "waiting", expectedVersion: 1 },
    { status: "in_progress", expectedVersion: 2 },
  ]);
  await act(async () => {
    server.heldWrites[1]?.answer(saved({ ...task, row_version: 3 }));
    await expect(Promise.all(moves)).resolves.toEqual([true, true]);
  });
});

test("a move that was waiting behind a refused one does not take the version nobody has seen", async () => {
  const task = makeTask({ id: "unseen" });
  const { server, result } = await shown([task], BOARD);
  server.holdWrites = true;
  const moves: Promise<boolean | "changed">[] = [];
  act(() => {
    moves.push(result.current.moveTask("unseen", "waiting", 0));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    moves.push(result.current.moveTask("unseen", "in_progress", 0));
  });

  for (const index of [0, 1]) {
    await waitFor(() => expect(server.heldWrites).toHaveLength(index + 1));
    await act(async () => {
      server.heldWrites[index]?.answer(changed({ ...task, row_version: 9 }));
      await expect(moves[index]).resolves.toBe("changed");
    });
  }

  expect(server.writes[1]?.body).toMatchObject({ expectedVersion: 1 });
});

test("several tasks at once are separate actions: one key each, and one refusal leaves the others saved", async () => {
  const { server, result } = await shown(
    ["one", "two", "three"].map((id) => makeTask({ id })),
  );

  server.write = ({ path }) =>
    path.endsWith("/two")
      ? Response.json({ error: "Not now" }, { status: 503 })
      : saved(
          makeTask({
            id: path.split("/").at(-1) ?? "",
            status: "completed",
            row_version: 2,
          }),
        );

  await act(async () => {
    await expect(
      Promise.all(
        ["one", "two", "three"].map((id) => result.current.completeTask(id)),
      ),
    ).resolves.toEqual([true, false, true]);
  });
  expect(new Set(server.keys).size).toBe(3);
  await act(async () => {
    await expect(result.current.completeTask("two")).resolves.toBe(false);
  });
  expect(server.keys[3]).toBe(server.keys[1]);
});
