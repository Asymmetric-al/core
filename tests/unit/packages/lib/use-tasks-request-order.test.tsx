// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import { useTasks } from "../../../../packages/lib/hooks/use-tasks";

import type { Task } from "../../../../packages/lib/hooks/use-tasks";

const created: Task = {
  id: "created-task",
  donor_id: "donor-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-05T00:00:00Z",
  updated_at: "2026-10-05T00:00:00Z",
};

function pendingResponse() {
  return Promise.withResolvers<Response>();
}

function response(tasks: Task[]) {
  return Response.json(
    { tasks },
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

const fetchMock = vi.fn<typeof fetch>();

const failures: unknown[] = [];
let session = Promise.withResolvers<Response>();

async function signIn() {
  await act(async () => {
    session.resolve(
      Response.json({
        user: { id: "user-1", email: null },
        profile: {
          id: "missionary-fixture",
          user_id: "user-1",
          email: null,
          first_name: null,
          last_name: null,
          display_name: null,
          avatar_url: null,
        },
      }),
    );
    await session.promise;
  });
}

async function transport(input: RequestInfo | URL, init?: RequestInit) {
  try {
    if (input === "/api/auth/session?profile=1" && init?.method === "GET") {
      return await session.promise;
    }

    const method = init?.method;

    const reading =
      method === "GET" &&
      (input === "/api/missionary/tasks?" ||
        input === "/api/missionary/tasks?donorId=donor-fixture");

    if (
      !reading &&
      !(
        (method === "POST" && input === "/api/missionary/tasks") ||
        (method === "DELETE" && input === "/api/missionary/tasks/next")
      )
    ) {
      throw new Error("Unexpected task request");
    }

    const reply = await fetchMock(input, init);

    if (!(reply instanceof Response)) {
      throw new TypeError("Unexpected extra task request");
    }

    return reply;
  } catch (error) {
    failures.push(error);
    throw error;
  }
}

beforeEach(() => {
  fetchMock.mockReset();
  session = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assert.deepEqual(failures.splice(0), []);
});

test("keeps task fields on read and create, and still parses acknowledgements for deletes", async () => {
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

  const next = { ...task, id: "next", sort_key: -1, donor: null };
  fetchMock
    .mockResolvedValueOnce(Response.json({ tasks: [task] }))
    .mockResolvedValueOnce(Response.json({ task: next }, { status: 201 }))
    .mockResolvedValueOnce(new Response("unfinished", { status: 200 }))
    .mockResolvedValueOnce(Response.json(false));
  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();
  await act(() => result.current.refresh());
  expect(result.current.tasks).toStrictEqual([task]);
  await act(async () => {
    await expect(
      result.current.createTask({
        title: created.title,
        task_type: created.task_type,
        priority: created.priority,
        status: created.status,
      }),
    ).resolves.toStrictEqual(next);
  });
  expect(result.current.tasks).toStrictEqual([next, task]);
  await act(async () => {
    await expect(result.current.deleteTask(next.id)).resolves.toBe(false);
  });
  expect(result.current.tasks).toStrictEqual([next, task]);
  await act(async () => {
    await expect(result.current.deleteTask(next.id)).resolves.toBe(true);
  });
  expect(result.current.tasks).toStrictEqual([task]);
});

test("keeps a null donor email and extra fields on a created task", async () => {
  const task = {
    ...created,
    donor: { id: "donor-fixture", name: "Anonymous", email: null, extra: 0 },
    metadata: { attempts: 0 },
  };

  fetchMock.mockResolvedValueOnce(Response.json({ task }, { status: 201 }));
  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();

  await act(async () => {
    await expect(
      result.current.createTask({
        title: created.title,
        task_type: created.task_type,
        priority: created.priority,
        status: created.status,
      }),
    ).resolves.toStrictEqual(task);
  });
  expect(result.current.tasks).toStrictEqual([task]);
});

test("does not insert or report success for a create response without a valid task", async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ task: { ...created, sort_key: "0" } }),
  );
  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();
  await act(async () => {
    await expect(
      result.current.createTask({
        title: created.title,
        task_type: created.task_type,
        priority: created.priority,
        status: created.status,
      }),
    ).resolves.toBeNull();
  });
  expect(result.current.tasks).toStrictEqual([]);
});

test("keeps the post-save refresh after auth bootstrap starts the initial fetch", async () => {
  const older = pendingResponse();
  const newer = pendingResponse();
  fetchMock
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);

  const { result } = renderHook(() => useTasks({ donorId: "donor-fixture" }));

  expect(result.current.loading).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();

  await signIn();
  expect(fetchMock).toHaveBeenCalledOnce();
  let refresh = Promise.resolve();
  act(() => {
    refresh = result.current.refresh();
  });
  await act(async () => {
    newer.resolve(response([created]));
    await refresh;
  });
  await act(async () => {
    older.resolve(response([]));
  });
  expect(result.current.filteredTasks.map((task) => task.id)).toEqual([
    "created-task",
  ]);
  expect(result.current.loading).toBe(false);
  expect(result.current.error).toBeNull();
});

test("keeps the newest refresh result when an older empty response arrives last", async () => {
  const older = pendingResponse();
  const newer = pendingResponse();
  fetchMock
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);

  const { result } = renderHook(() =>
    useTasks({ donorId: "donor-fixture", autoFetch: false }),
  );

  await signIn();

  let first = Promise.resolve();
  let second = Promise.resolve();
  act(() => {
    first = result.current.refresh();
    second = result.current.refresh();
  });
  await act(async () => {
    newer.resolve(response([created]));
    await second;
  });
  expect(result.current.filteredTasks.map((task) => task.id)).toEqual([
    "created-task",
  ]);
  await act(async () => {
    older.resolve(response([]));
    await first;
  });
  expect(result.current.filteredTasks.map((task) => task.id)).toEqual([
    "created-task",
  ]);
  expect(result.current.error).toBeNull();
  expect(result.current.loading).toBe(false);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/missionary/tasks?donorId=donor-fixture",
    "/api/missionary/tasks?donorId=donor-fixture",
  ]);
});

test("ignores an older failure while the newest refresh is pending", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const older = pendingResponse();
  const newer = pendingResponse();
  fetchMock
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();
  let first = Promise.resolve();
  let second = Promise.resolve();
  act(() => {
    first = result.current.refresh();
    second = result.current.refresh();
  });
  await act(async () => {
    older.resolve(
      Response.json(
        { error: "Older failure" },
        {
          status: 500,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      ),
    );
    await first;
  });
  expect(result.current.loading).toBe(true);
  expect(result.current.error).toBeNull();
  await act(async () => {
    newer.resolve(response([created]));
    await second;
  });
  expect(result.current.tasks.map((task) => task.id)).toEqual(["created-task"]);
  expect(result.current.loading).toBe(false);
});

test("preserves the newest error when an older success arrives afterward", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const older = pendingResponse();
  const newer = pendingResponse();
  fetchMock
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();
  let first = Promise.resolve();
  let second = Promise.resolve();
  act(() => {
    first = result.current.refresh();
    second = result.current.refresh();
  });
  await act(async () => {
    newer.resolve(
      Response.json(
        { error: "Current failure" },
        {
          status: 500,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      ),
    );
    await second;
  });
  await act(async () => {
    older.resolve(response([created]));
    await first;
  });
  expect(result.current.tasks).toEqual([]);
  expect(result.current.error).toBe("Current failure");
  expect(result.current.loading).toBe(false);
});

test("updates the local calendar when the tasks change, not on filter changes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 1, 12));

  const due = { ...created, due_date: new Date(2026, 10, 1, 13).toISOString() };

  fetchMock
    .mockResolvedValueOnce(response([due]))
    .mockResolvedValueOnce(response([due]));

  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();

  await act(() => result.current.refresh());
  expect(result.current.stats).toMatchObject({ dueToday: 1, overdue: 0 });

  vi.setSystemTime(new Date(2026, 10, 2, 12));
  act(() => result.current.setFilters({ search: "Call" }));
  expect(result.current.stats).toMatchObject({ dueToday: 1, overdue: 0 });

  await act(() => result.current.refresh());
  expect(result.current.stats).toMatchObject({ dueToday: 0, overdue: 1 });
});

test("counts a refresh committed after local midnight against the new day", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 1, 23, 59, 59));

  const due = { ...created, due_date: new Date(2026, 10, 1, 13).toISOString() };

  fetchMock.mockResolvedValueOnce(response([due]));

  const { result } = renderHook(() => useTasks({ autoFetch: false }));
  await signIn();

  await act(async () => {
    await result.current.refresh();
    vi.setSystemTime(new Date(2026, 10, 2, 0, 0, 1));
  });

  expect(result.current.tasks).toHaveLength(1);
  expect(result.current.stats).toMatchObject({ dueToday: 0, overdue: 1 });
});
