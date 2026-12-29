// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import type { Task, TaskQuery } from "@asym/lib/hooks/use-tasks";

import { makeTask, serveTaskApi } from "./task-api-server";
import { renderDocumentScope } from "../database/scope-fixture";

type MoveResult = ReturnType<ReturnType<typeof useTasks>["moveTask"]>;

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
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

const OPEN: TaskQuery = { view: "open" };
const BOARD: TaskQuery = { view: "board" };

const rendered = () =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  });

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

const saved = (task: Task, rowVersion = task.row_version) =>
  Response.json({ task, rowVersion });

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
    await expect(result.current.deleteTask(newest)).resolves.toMatchObject({
      reason: "changed",
    });
  });
  expect(toast.error).toHaveBeenLastCalledWith(
    "This task was changed in the meantime. It was not deleted.",
  );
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
  const moves: MoveResult[] = [];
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
    server.heldWrites[0]?.answer(
      saved({ ...task, status: "waiting", row_version: 2 }),
    );
    await moves[0];
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(2));
  expect(server.writes.map(({ body }) => body)).toMatchObject([
    { status: "waiting", expectedVersion: 1 },
    { status: "in_progress", expectedVersion: 2 },
  ]);
  await act(async () => {
    server.heldWrites[1]?.answer(
      saved({ ...task, status: "in_progress", row_version: 3 }),
    );
    await expect(Promise.all(moves)).resolves.toEqual([true, true]);
  });
});

test("a change that was waiting behind a refused one is not sent and says the same", async () => {
  const task = makeTask({ id: "unseen" });
  const { server, result } = await shown([task], BOARD);
  server.holdWrites = true;
  const moves: MoveResult[] = [];
  act(() => {
    moves.push(result.current.moveTask("unseen", "waiting", 0));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    moves.push(result.current.moveTask("unseen", "in_progress", 0));
  });
  await waitFor(() =>
    expect(result.current.tasks[0]?.status).toBe("in_progress"),
  );
  server.holdReads = true;
  await act(async () => {
    server.heldWrites[0]?.answer(changed({ ...task, row_version: 9 }));
    await expect(Promise.all(moves)).resolves.toMatchObject([
      { reason: "changed" },
      { reason: "changed" },
    ]);
  });
  expect(server.writes).toHaveLength(1);
  await waitFor(() =>
    expect(result.current.tasks[0]?.status).toBe("not_started"),
  );
});

test("a failed move leaves the card where its later move puts it, and touches no other card", async () => {
  const card = makeTask({ id: "card" });
  const other = makeTask({ id: "other" });
  const { server, result } = await shown([card, other], BOARD);

  const status = (id: string) =>
    result.current.tasks.find((task) => task.id === id)?.status;

  server.holdWrites = true;
  server.holdReads = true;
  const moves: MoveResult[] = [];
  const completed: Promise<boolean>[] = [];
  act(() => {
    moves.push(result.current.moveTask("card", "waiting", 0));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    moves.push(result.current.moveTask("card", "in_progress", 0));
    completed.push(result.current.completeTask("other"));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(2));
  await waitFor(() => expect(status("card")).toBe("in_progress"));
  await act(async () => {
    server.heldWrites[1]?.answer(
      saved({ ...other, status: "completed", row_version: 2 }),
    );
    await completed[0];
    server.heldWrites[0]?.answer(
      Response.json({ error: "Not now" }, { status: 503 }),
    );
    await moves[0];
  });
  await rendered();
  expect(status("card")).toBe("in_progress");
  expect(status("other")).toBe("completed");
  await waitFor(() => expect(server.heldWrites).toHaveLength(3));
  await act(async () => {
    server.heldWrites[2]?.answer(
      Response.json({ error: "Not now" }, { status: 503 }),
    );
    await moves[1];
  });
  await waitFor(() => expect(status("card")).toBe("not_started"));
  expect(status("other")).toBe("completed");
});

test.each([
  {
    name: "goes where the move puts it when the move is saved",
    answer: () =>
      saved(makeTask({ id: "card", status: "waiting", row_version: 3 })),
    end: "waiting",
  },
  {
    name: "goes to Completed when the move fails",
    answer: () => Response.json({ error: "Not now" }, { status: 503 }),
    end: "completed",
  },
])("a card that is completed and then moved $name", async ({ answer, end }) => {
  const card = makeTask({ id: "card" });
  const { server, result } = await shown([card], BOARD);
  const status = () => result.current.tasks[0]?.status;
  server.holdWrites = true;
  server.holdReads = true;
  const completed: Promise<boolean>[] = [];
  const moves: MoveResult[] = [];
  act(() => {
    completed.push(result.current.completeTask("card"));
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  act(() => {
    moves.push(result.current.moveTask("card", "waiting", 0));
  });
  await waitFor(() => expect(status()).toBe("waiting"));
  await act(async () => {
    server.heldWrites[0]?.answer(
      saved({ ...card, status: "completed", row_version: 2 }),
    );
    await completed[0];
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(2));
  await rendered();
  expect(status()).toBe("waiting");
  await act(async () => {
    server.heldWrites[1]?.answer(answer());
    await moves[0];
  });
  await rendered();
  expect(status()).toBe(end);
});

test("acts on the version of the row that is shown, not of a view nobody has open", async () => {
  const old = makeTask({ id: "seen" });
  const server = serveTaskApi([old]);

  const { result, rerender } = renderHook(
    ({ query }: { query: TaskQuery }) => useTasks({ query }),
    { wrapper: QueryProvider, initialProps: { query: BOARD } },
  );

  await waitFor(() => expect(result.current.tasks).toHaveLength(1));
  const newer = { ...old, title: "Changed elsewhere", row_version: 2 };
  server.tasks = [newer];
  rerender({ query: OPEN });
  await waitFor(() =>
    expect(result.current.tasks[0]?.title).toBe("Changed elsewhere"),
  );
  server.write = () => {
    server.tasks = [{ ...newer, status: "completed", row_version: 3 }];

    return saved({ ...newer, status: "completed", row_version: 3 });
  };

  await act(async () => {
    await expect(result.current.completeTask("seen")).resolves.toBe(true);
  });
  expect(server.writes[0]?.body).toMatchObject({ expectedVersion: 2 });

  server.holdReads = true;
  rerender({ query: BOARD });
  expect(result.current.tasks).toEqual([]);
});

test("a replay shows only the acknowledged version and a failed refresh hides the card", async () => {
  const task = makeTask({ id: "replayed", title: "As shown" });
  const { server, result } = await shown([task], BOARD);
  server.holdReads = true;
  server.write = () => {
    throw new TypeError("Failed to fetch");
  };

  await act(async () => {
    await expect(result.current.completeTask("replayed")).resolves.toBe(false);
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(1));

  const newer = makeTask({
    id: "replayed",
    title: "Changed elsewhere",
    status: "completed",
    row_version: 3,
  });

  server.write = () => saved(newer, 2);
  await act(async () => {
    await expect(result.current.completeTask("replayed")).resolves.toBe(true);
  });
  await waitFor(() => expect(server.heldReads).toHaveLength(2));
  expect(server.keys[0]).toMatch(UUID);
  expect(server.keys[1]).toBe(server.keys[0]);
  expect(server.writes[1]?.body).toMatchObject({ expectedVersion: 1 });
  await waitFor(() =>
    expect(result.current.tasks[0]).toMatchObject({
      title: "As shown",
      status: "completed",
      row_version: 2,
    }),
  );

  server.heldReads[1]?.answer(
    Response.json({ error: "Not now" }, { status: 503 }),
  );
  await waitFor(() => expect(result.current.error).toBe("Not now"));
  expect(result.current.tasks).toEqual([]);
  expect(result.current.view).toBeUndefined();
  expect(result.current.refreshError).toBeNull();

  server.holdReads = false;
  server.tasks = [newer];
  await act(() => result.current.refresh());
  await waitFor(() => expect(result.current.tasks[0]).toMatchObject(newer));
});

test.each([
  {
    name: "a lost answer",
    answer: (): Response => {
      throw new TypeError("Failed to fetch");
    },
    refusal: { reason: "failed", message: UNKNOWN },
  },
  {
    name: "a gateway that gave up",
    answer: () => new Response("", { status: 504 }),
    refusal: { reason: "failed", message: UNKNOWN },
  },
  {
    name: "a refusal",
    answer: () => Response.json({ error: "No task access" }, { status: 403 }),
    refusal: { reason: "failed", message: "No task access" },
  },
])("a move answers why it failed: $name", async ({ answer, refusal }) => {
  const { server, result } = await shown([makeTask({ id: "why" })], BOARD);
  server.write = answer;
  await act(async () => {
    await expect(
      result.current.moveTask("why", "waiting", 0),
    ).resolves.toMatchObject(refusal);
  });
  expect(toast.error).not.toHaveBeenCalled();
});

test("deleting a task that is already gone is done, and says so", async () => {
  const task = makeTask({ id: "gone" });
  const { server, result } = await shown([task]);
  server.write = () =>
    Response.json(
      { code: "task_not_found", error: "Not found" },
      { status: 404 },
    );
  server.holdReads = true;
  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toBe(true);
  });
  expect(toast.success).toHaveBeenCalledExactlyOnceWith(
    "This task was already deleted.",
  );
  await waitFor(() => expect(result.current.tasks).toEqual([]));
  expect(toast.error).not.toHaveBeenCalled();
});

test("a delete whose answer was lost says so once, and is sent again as the same command with the version shown", async () => {
  const task = makeTask({ id: "maybe", row_version: 4 });
  const { server, result } = await shown([task]);
  server.write = () => {
    throw new TypeError("Failed to fetch");
  };

  server.tasks = [];
  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toMatchObject({
      reason: "failed",
      message:
        "We couldn’t tell whether this task was deleted. Try again: that is safe.",
    });
  });
  expect(toast.error).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.tasks).toEqual([]));

  server.write = () => Response.json({ success: true });
  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toBe(true);
  });
  expect(server.writes.map(({ body }) => body)).toEqual([
    { expectedVersion: 4 },
    { expectedVersion: 4 },
  ]);
  expect(server.keys[1]).toBe(server.keys[0]);
});

test("a delete asked while the person's own change was being saved builds on that change", async () => {
  const task = makeTask({ id: "own" });
  const { server, result } = await shown([task], BOARD);
  server.write = () => saved({ ...task, status: "completed", row_version: 2 });
  await act(async () => {
    await result.current.completeTask("own");
  });
  server.write = () => Response.json({ success: true });
  await act(async () => {
    await expect(result.current.deleteTask(task)).resolves.toBe(true);
  });
  expect(server.writes[1]?.body).toEqual({ expectedVersion: 2 });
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

const several = () => [
  makeTask({ id: "one", row_version: 1, sort_key: 1 }),
  makeTask({ id: "two", row_version: 5, sort_key: 2 }),
  makeTask({ id: "three", row_version: 2, sort_key: 3 }),
];

const idOf = (path: string) => path.split("/").at(-1);

test("marks several tasks done with one key and one version each, and reads the page again once", async () => {
  const { server, result } = await shown(several());
  const reads = server.reads.length;
  const counts = server.counts.length;
  server.write = ({ path }) => {
    const task = several().find(({ id }) => id === idOf(path));

    if (!task) {
      throw new Error("Unknown task");
    }

    const done: Task = {
      ...task,
      status: "completed",
      completed_at: "2026-12-24T08:00:00Z",
      row_version: (task.row_version ?? 0) + 1,
    };

    server.tasks = server.tasks.map((other) =>
      other.id === done.id ? done : other,
    );

    return saved(done);
  };

  await act(async () => {
    await expect(
      result.current.changeSeveral(result.current.tasks, {
        status: "completed",
      }),
    ).resolves.toEqual([]);
  });

  expect(server.writes.map(({ path, body }) => [idOf(path), body])).toEqual([
    ["one", { status: "completed", expectedVersion: 1 }],
    ["two", { status: "completed", expectedVersion: 5 }],
    ["three", { status: "completed", expectedVersion: 2 }],
  ]);
  expect(new Set(server.keys).size).toBe(3);
  await waitFor(() => expect(result.current.tasks).toEqual([]));
  await rendered();
  expect(server.reads).toHaveLength(reads + 1);
  expect(server.counts).toHaveLength(counts + 1);
  expect(toast.success).not.toHaveBeenCalled();
});

test("says which of several tasks were not changed, goes on with the rest, and sends an unanswered one again with its key", async () => {
  const { server, result } = await shown(several());
  const tasks = result.current.tasks;
  server.write = ({ path }) => {
    if (idOf(path) === "one") {
      return changed(makeTask({ id: "one", row_version: 9 }));
    }

    if (idOf(path) === "two") {
      throw new TypeError("Failed to fetch");
    }

    return Response.json({ ok: true });
  };

  let unchanged: Awaited<ReturnType<typeof result.current.changeSeveral>> =
    null;

  await act(async () => {
    unchanged = await result.current.changeSeveral(tasks, "delete");
  });
  expect(unchanged).toMatchObject([
    {
      task: { id: "one" },
      reason: "changed",
      message: "This task was changed in the meantime. It was not deleted.",
    },
    { task: { id: "two" }, reason: "failed" },
  ]);
  expect(server.writes).toHaveLength(3);

  const lost = server.keys[1];
  server.write = () => Response.json({ ok: true });
  await act(async () => {
    await result.current.changeSeveral(
      tasks.filter(({ id }) => id === "two"),
      "delete",
    );
  });
  expect(server.keys.at(-1)).toBe(lost);
});

test("names every task that was not tried once the worker record turns out not to be set up", async () => {
  const { server, result } = await shown(several());
  server.write = ({ path }) =>
    idOf(path) === "one"
      ? Response.json({ ok: true })
      : Response.json(
          { code: "WORKER_RECORD_NOT_SET_UP", error: "Not set up" },
          { status: 409 },
        );

  let unchanged: Awaited<ReturnType<typeof result.current.changeSeveral>> =
    null;

  await act(async () => {
    unchanged = await result.current.changeSeveral(
      result.current.tasks,
      "delete",
    );
  });
  expect(server.writes.map(({ path }) => idOf(path))).toEqual(["one", "two"]);
  expect(unchanged).toMatchObject([
    { task: { id: "two" }, reason: "not_set_up" },
    { task: { id: "three" }, reason: "not_set_up" },
  ]);
});

test("a chosen task that a newer read shows with another status is sent, not taken as done", async () => {
  const waiting = makeTask({
    id: "one",
    row_version: 1,
    sort_key: 1,
    status: "waiting",
  });

  const { server, result } = await shown([waiting]);
  const chosen = result.current.tasks;
  const newer: Task = { ...waiting, status: "in_progress", row_version: 2 };
  server.tasks = [newer];
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() =>
    expect(result.current.tasks[0]?.status).toBe("in_progress"),
  );
  server.write = () => changed(newer);
  await act(async () => {
    await expect(
      result.current.changeSeveral(chosen, { status: "waiting" }),
    ).resolves.toMatchObject([{ task: { id: "one" }, reason: "changed" }]);
  });
  expect(server.writes).toHaveLength(1);
});

test("a second press while several tasks are being changed sends nothing", async () => {
  const { server, result } = await shown(several());
  server.holdWrites = true;
  let first: Promise<unknown> = Promise.resolve();
  act(() => {
    first = result.current.changeSeveral(result.current.tasks.slice(0, 1), {
      status: "waiting",
    });
  });
  await waitFor(() => expect(server.heldWrites).toHaveLength(1));
  await act(async () => {
    await expect(
      result.current.changeSeveral(result.current.tasks, { status: "waiting" }),
    ).resolves.toBeNull();
    server.heldWrites[0]?.answer();
    await first;
  });
  expect(server.writes).toHaveLength(1);
});

test("a task that is already deleted counts as deleted, and as unchanged for another change", async () => {
  const { server, result } = await shown(several());
  const tasks = result.current.tasks;
  server.write = () =>
    Response.json(
      { code: "task_not_found", error: "Not found" },
      { status: 404 },
    );
  await act(async () => {
    await expect(
      result.current.changeSeveral(tasks.slice(0, 1), "delete"),
    ).resolves.toEqual([]);
    await expect(
      result.current.changeSeveral(tasks.slice(1, 2), { status: "waiting" }),
    ).resolves.toMatchObject([
      { reason: "gone", message: "This task was deleted in the meantime." },
    ]);
  });
});

test("logs a refused change without the title or the description of the task", async () => {
  const task = makeTask({ id: "private", row_version: 3 });
  const { server, result } = await shown([task]);
  server.write = () =>
    changed({
      ...task,
      title: "Thank Ada Quill",
      description: "Lost her mother",
      row_version: 4,
    });

  await act(async () => {
    await expect(result.current.completeTask("private")).resolves.toBe(false);
  });

  const logged = JSON.stringify(vi.mocked(console.error).mock.calls);

  expect(logged).toContain("task_changed");
  expect(logged).toContain("409");
  expect(logged).not.toContain("Ada Quill");
  expect(logged).not.toContain("her mother");
});

const SCOPE = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-00000000000a",
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  addressPrefix: "/00000000-0000-4000-8000-00000000000a",
};

const STORAGE = "asym.missionary.pending-task-commands.v1";

test("a move whose answer was lost keeps its key and its entry through an expired session", async () => {
  await renderDocumentScope(SCOPE);

  const { server, result } = await shown([
    makeTask({ id: "session", row_version: 3 }),
  ]);

  server.write = () => {
    throw new TypeError("Failed to fetch");
  };

  await act(() => result.current.completeTask("session"));
  server.write = () =>
    Response.json({ error: "Please sign in." }, { status: 401 });
  await act(() => result.current.completeTask("session"));
  expect(window.sessionStorage.getItem(STORAGE)).toContain(server.keys[0]);
  server.write = () => Response.json({ ok: true });
  await act(() => result.current.completeTask("session"));
  expect(server.keys).toHaveLength(3);
  expect(new Set(server.keys).size).toBe(1);
  expect(window.sessionStorage.getItem(STORAGE)).toBeNull();
});

test("a saved change retires an older unanswered one of the same task", async () => {
  await renderDocumentScope(SCOPE);

  const task = makeTask({ id: "again", row_version: 3 });
  const { server, result } = await shown([task]);

  server.write = () => {
    throw new TypeError("Failed to fetch");
  };

  await act(() => result.current.changeSeveral([task], { status: "waiting" }));
  expect(window.sessionStorage.getItem(STORAGE)).toContain(server.keys[0]);
  server.write = () => saved({ ...task, status: "completed", row_version: 4 });
  await act(() => result.current.completeTask("again"));
  expect(window.sessionStorage.getItem(STORAGE)).toBeNull();
});

test("a repeated change that was overtaken is not reported as if it had just happened", async () => {
  const first = makeTask({ id: "overtaken", row_version: 3 });
  const deleted = makeTask({ id: "deleted", row_version: 3 });
  const { server, result } = await shown([first, deleted]);
  server.write = ({ path }) =>
    idOf(path) === "deleted"
      ? Response.json({ task: null, rowVersion: 4 })
      : saved({ ...first, status: "completed", row_version: 5 }, 4);
  await act(async () => {
    await expect(
      result.current.changeSeveral([first, deleted], { status: "waiting" }),
    ).resolves.toMatchObject([
      {
        task: { id: "overtaken" },
        reason: "changed",
        message: "This was saved, but the task was changed again since.",
      },
      {
        task: { id: "deleted" },
        reason: "gone",
        message: "This task was deleted in the meantime.",
      },
    ]);
  });
});

test.each([
  { name: "a conflict", answer: changed },
  {
    name: "an overtaken change",
    answer: (task: Task) => saved(task, 2),
  },
])(
  "$name shows the newest version before any new read is answered",
  async ({ answer }) => {
    const task = makeTask({ id: "stale" });
    const { server, result } = await shown([task], BOARD);

    const newest = {
      ...task,
      title: "Newer title",
      status: "in_progress" as const,
      row_version: 5,
    };

    server.holdReads = true;
    server.write = () => answer(newest);
    await act(async () => {
      await expect(
        result.current.moveTask("stale", "waiting", 0),
      ).resolves.toMatchObject({ reason: "changed" });
    });
    await rendered();
    expect(result.current.tasks).toEqual([newest]);
    await act(async () => {
      await result.current.moveTask("stale", "waiting", 0);
    });
    expect(server.writes.at(-1)?.body).toMatchObject({ expectedVersion: 5 });
  },
);

test("a task that is gone leaves the page before any new read is answered", async () => {
  const { server, result } = await shown([makeTask({ id: "gone" })], BOARD);
  server.holdReads = true;
  server.write = () =>
    Response.json(
      { code: "task_not_found", error: "Not found" },
      { status: 404 },
    );
  await act(async () => {
    await expect(
      result.current.moveTask("gone", "waiting", 0),
    ).resolves.toMatchObject({ reason: "gone" });
  });
  await rendered();
  expect(result.current.tasks).toEqual([]);
});
