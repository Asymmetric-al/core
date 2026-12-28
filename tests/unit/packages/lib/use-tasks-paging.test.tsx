// @vitest-environment jsdom

import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryProvider } from "@asym/database/providers";
import { useDonorTasks, useTasks } from "@asym/lib/hooks/use-tasks";
import type { Task, TaskQuery } from "@asym/lib/hooks/use-tasks";

import { TaskRefreshNotice } from "../../../../apps/missionary/components/task-refresh-notice";
import { serveTasks } from "../../apps/missionary/app/tasks/task-requests";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../../apps/missionary/task-server";
import { makeTask, serveTaskApi, WORKER_REFUSED } from "./task-api-server";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function many(count: number, fields: Partial<Task> = {}, prefix = "t") {
  return Array.from({ length: count }, (_, index) =>
    makeTask({
      ...fields,
      id: `${prefix}${String(index).padStart(4, "0")}`,
      sort_key: index,
    }),
  );
}

async function show(query: TaskQuery, tasks: readonly Task[]) {
  const server = serveTaskApi(tasks);

  const { result } = renderHook(() => useTasks({ query }), {
    wrapper: QueryProvider,
  });

  await waitFor(() => expect(result.current.loading).toBe(false));

  return { server, result };
}

async function showPartner(donorId: string, tasks: readonly Task[]) {
  const server = serveTaskApi(tasks);

  const { result, rerender } = renderHook(
    (id: string) => useDonorTasks({ donorId: id }),
    { initialProps: donorId, wrapper: QueryProvider },
  );

  await waitFor(() => expect(result.current.loading).toBe(false));

  return { server, result, rerender };
}

const ids = (tasks: readonly Task[]) => tasks.map(({ id }) => id);

describe("loading more tasks", () => {
  it("pages only the partner's completed tasks while the active list has its own cursor", async () => {
    const donorId = "donor-anna";
    const active = many(51, { donor_id: donorId });
    const done = many(56, { donor_id: donorId, status: "completed" }, "done");

    const { result, server } = await showPartner(donorId, [
      ...active,
      ...done,
      ...many(10, { donor_id: "donor-ben", status: "completed" }, "other"),
    ]);

    const open = result.current.open;
    expect(open?.next).toBe("after-50");
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(
      ids(done.slice(0, 5)),
    );
    const initialReads = server.reads.length;

    await act(() => result.current.loadMoreCompleted());
    await waitFor(() =>
      expect(result.current.completed?.next).toBe("after-55"),
    );
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(
      ids(done.slice(0, 55)),
    );
    await act(() => result.current.loadMoreCompleted());
    await waitFor(() => expect(result.current.completed?.next).toBeNull());
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(ids(done));
    expect(result.current.open).toEqual(open);
    expect(server.reads.slice(initialReads)).toEqual([
      "/api/missionary/tasks?view=completed&limit=50&donorId=donor-anna&cursor=after-5",
      "/api/missionary/tasks?view=completed&limit=50&donorId=donor-anna&cursor=after-55",
    ]);
  });

  it("refresh keeps the completed pages the missionary opened for this partner", async () => {
    const donorId = "donor-anna";
    const done = many(105, { donor_id: donorId, status: "completed" });
    const { result } = await showPartner(donorId, done);
    await act(() => result.current.loadMoreCompleted());
    await act(() => result.current.loadMoreCompleted());
    await waitFor(() =>
      expect(result.current.completed?.tasks).toHaveLength(105),
    );
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(ids(done));
  });

  it("a late completed page stays out of the next partner's tasks", async () => {
    const anna = many(6, { donor_id: "donor-anna", status: "completed" }, "a");
    const ben = many(6, { donor_id: "donor-ben", status: "completed" }, "b");

    const { server, result, rerender } = await showPartner("donor-anna", [
      ...anna,
      ...ben,
    ]);

    server.holdReads = true;
    let pending = Promise.resolve();
    act(() => {
      pending = result.current.loadMoreCompleted();
    });
    await waitFor(() => expect(server.heldReads).toHaveLength(1));
    server.holdReads = false;
    rerender("donor-ben");
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      server.heldReads[0]?.answer();
      await pending;
    });
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(
      ids(ben.slice(0, 5)),
    );
    await act(() => result.current.loadMoreCompleted());
    await waitFor(() => expect(result.current.completed?.next).toBeNull());
    expect(ids(result.current.completed?.tasks ?? [])).toEqual(ids(ben));
  });

  it("the list opens with 50 tasks and adds the next 50 below them, each once", async () => {
    const all = many(130);
    const { server, result } = await show({ view: "open" }, all);
    expect(ids(result.current.tasks)).toEqual(ids(all.slice(0, 50)));
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(100));
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(130));
    expect(ids(result.current.tasks)).toEqual(ids(all));
    expect(result.current.view?.lanes.list?.next).toBeNull();
    const asked = server.reads.length;
    await act(() => result.current.loadMore());
    expect(server.reads).toHaveLength(asked);
  });

  it("a board column opens with 25 tasks and its full count, and adds only its own tasks", async () => {
    const waiting = many(60, { status: "waiting" }, "w");
    const toDo = many(40, {}, "n");

    const { server, result } = await show({ view: "board" }, [
      ...waiting,
      ...toDo,
    ]);

    const lane = (name: "waiting" | "not_started") =>
      result.current.view?.lanes[name];

    expect(lane("waiting")?.tasks).toHaveLength(25);
    expect(lane("waiting")?.total).toBe(60);
    await act(() => result.current.loadMore("waiting"));
    await waitFor(() => expect(lane("waiting")?.tasks).toHaveLength(50));
    expect(ids(lane("waiting")?.tasks ?? [])).toEqual(
      ids(waiting.slice(0, 50)),
    );
    expect(lane("not_started")?.tasks).toHaveLength(25);
    expect(server.reads.at(-1)).toBe(
      "/api/missionary/tasks?view=all&limit=25&status=waiting&cursor=after-25",
    );
  });

  it("two presses ask once", async () => {
    const { server, result } = await show({ view: "open" }, many(120));
    server.holdReads = true;
    let first = Promise.resolve();
    let second = Promise.resolve();
    act(() => {
      first = result.current.loadMore();
      second = result.current.loadMore();
    });
    await waitFor(() =>
      expect(result.current.view?.lanes.list?.more).toBe("loading"),
    );
    expect(server.heldReads).toHaveLength(1);
    await act(async () => {
      server.heldReads[0]?.answer();
      await Promise.all([first, second]);
    });
    await waitFor(() => expect(result.current.tasks).toHaveLength(100));
  });

  it("a failed page keeps the tasks on screen and can be asked for again", async () => {
    const { server, result } = await show({ view: "open" }, many(70));
    server.read = () => Response.json({ error: "Broken" }, { status: 500 });
    await act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.view?.lanes.list?.more).toBe("failed"),
    );
    expect(result.current.tasks).toHaveLength(50);
    expect(result.current.error).toBeNull();
    server.read = undefined;
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(70));
    expect(result.current.view?.lanes.list?.more).toBe("idle");
  });

  it("keeps a refusal when Retry is pressed twice before the button updates", async () => {
    const { server, result } = await show({ view: "open" }, many(70));

    const failures = [
      Response.json({ error: "Unavailable" }, { status: 500 }),
      Response.json({ error: "Access refused" }, { status: 403 }),
      Response.json({ error: "Later failure" }, { status: 500 }),
    ];

    server.read = (path) => {
      if (isTaskCountsRead(path)) {
        return taskCountsAnswer(path, server.tasks);
      }

      return failures.shift() ?? Response.error();
    };

    await act(() => result.current.refresh());
    await waitFor(() =>
      expect(result.current.refreshError).toBe("Unavailable"),
    );
    expect(result.current.tasks).toHaveLength(50);

    const view = render(<TaskRefreshNotice source={result.current} />);
    const retry = view.getByRole("button", { name: "Retry" });
    act(() => {
      retry.click();
      retry.click();
    });
    await waitFor(() => expect(result.current.error).toBe("Access refused"));
    expect(result.current.tasks).toHaveLength(0);
    expect(result.current.refreshError).toBeNull();
    expect(server.reads).toHaveLength(3);
    expect(server.counts).toHaveLength(3);

    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.error).toBe("Later failure"));
    expect(result.current.tasks).toHaveLength(0);
    expect(result.current.refreshError).toBeNull();
  });

  it("keeps a completed page when a concurrent refresh is canceled and its replacement fails", async () => {
    const { server, result } = await show({ view: "open" }, many(120));
    server.holdReads = true;
    let page = Promise.resolve();
    let refresh = Promise.resolve();
    act(() => {
      page = result.current.loadMore();
    });
    await waitFor(() => expect(server.heldReads).toHaveLength(1));
    act(() => {
      refresh = result.current.refresh();
    });
    await waitFor(() => expect(server.heldReads).toHaveLength(2));
    await act(async () => {
      server.heldReads[0]?.answer();
      await page;
    });
    await waitFor(() => expect(result.current.tasks).toHaveLength(100));

    server.holdReads = false;
    server.read = (path) =>
      isTaskCountsRead(path)
        ? taskCountsAnswer(path, server.tasks)
        : Response.json({ error: "Refresh failed" }, { status: 500 });
    await act(async () => {
      await result.current.refresh();
      await refresh;
      server.heldReads[1]?.answer();
    });
    await waitFor(() =>
      expect(result.current.refreshError).toBe("Refresh failed"),
    );
    expect(result.current.view?.lanes.list?.more).toBe("idle");
    expect(result.current.tasks).toHaveLength(100);

    server.read = undefined;
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(120));
  });

  async function returnToOpenAfterPageFailure(status: number) {
    const rows = many(70);
    const all = [...rows, makeTask({ id: "done", status: "completed" })];
    const page = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<Response>();
    const answers = [all, page.promise, all, refresh.promise];
    serveTasks(() => answers.shift() ?? all);

    const open: TaskQuery = { view: "open" };

    const { result, rerender } = renderHook(
      (query: TaskQuery) => useTasks({ query }),
      { wrapper: QueryProvider, initialProps: open },
    );

    await waitFor(() => expect(result.current.tasks).toHaveLength(50));
    let loading = Promise.resolve();
    act(() => {
      loading = result.current.loadMore();
    });
    await waitFor(() =>
      expect(result.current.view?.lanes.list?.more).toBe("loading"),
    );
    rerender({ view: "completed" });
    await waitFor(() => expect(ids(result.current.tasks)).toEqual(["done"]));
    await act(async () => {
      page.resolve(Response.json({ error: "Page failed" }, { status }));
      await loading;
    });
    rerender({ view: "completed" });
    expect(ids(result.current.tasks)).toEqual(["done"]);
    expect(result.current.error).toBeNull();
    expect(result.current.refreshError).toBeNull();
    rerender(open);

    const failRefresh = () =>
      act(async () => {
        refresh.resolve(
          Response.json({ error: "Refresh failed" }, { status: 500 }),
        );
      });

    return { result, rows, failRefresh };
  }

  it("keeps Open and its retry when a page fails transiently while Done is shown", async () => {
    const { result, rows, failRefresh } =
      await returnToOpenAfterPageFailure(500);

    expect(result.current.tasks).toHaveLength(50);
    expect(result.current.view?.lanes.list?.more).toBe("failed");
    await failRefresh();
    await waitFor(() =>
      expect(result.current.refreshError).toBe("Refresh failed"),
    );
    expect(result.current.error).toBeNull();
    expect(ids(result.current.tasks)).toEqual(ids(rows.slice(0, 50)));
    expect(result.current.counts).toMatchObject({
      by_status: { not_started: 70, completed: 1 },
    });

    await act(() => result.current.loadMore());
    await waitFor(() => expect(ids(result.current.tasks)).toEqual(ids(rows)));
    expect(result.current.view?.lanes.list?.more).toBe("idle");
    expect(result.current.refreshError).toBe("Refresh failed");
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshError).toBeNull());
    expect(ids(result.current.tasks)).toEqual(ids(rows));
  });

  it("keeps Done but withdraws Open when a page refuses access while Done is shown", async () => {
    const { result, failRefresh } = await returnToOpenAfterPageFailure(403);
    expect(result.current.tasks).toEqual([]);
    await failRefresh();
    await waitFor(() => expect(result.current.error).toBe("Refresh failed"));
    expect(result.current.tasks).toEqual([]);
    expect(result.current.refreshError).toBeNull();
  });

  it.each([
    { status: 403, rows: 0, loading: true },
    { status: 500, rows: 50, loading: false },
  ])(
    "shows $rows Open rows when a page returns $status during a priority change",
    async ({ status, rows, loading }) => {
      const high = makeTask({ id: "urgent", priority: "high" });
      const server = serveTaskApi([...many(70), high]);
      const open: TaskQuery = { view: "open" };

      const { result, rerender } = renderHook(
        (query: TaskQuery) => useTasks({ query }),
        { wrapper: QueryProvider, initialProps: open },
      );

      await waitFor(() => expect(result.current.tasks).toHaveLength(50));
      server.holdReads = true;
      let page = Promise.resolve();
      act(() => {
        page = result.current.loadMore();
      });
      await waitFor(() => expect(server.heldReads).toHaveLength(1));
      rerender({ view: "open", priority: "high" });
      await waitFor(() => expect(server.heldReads).toHaveLength(2));
      expect(result.current.changing).toBe(true);
      expect(result.current.tasks).toHaveLength(50);

      await act(async () => {
        server.heldReads[0]?.answer(
          Response.json({ error: "Page failed" }, { status }),
        );
        await page;
      });
      await waitFor(() => expect(result.current.tasks).toHaveLength(rows));
      expect(result.current.loading).toBe(loading);
      expect(result.current.error).toBeNull();
      expect(result.current.refreshError).toBeNull();
      expect(server.heldReads[1]?.signal?.aborted).toBe(false);
      server.heldReads[1]?.answer();
      await waitFor(() =>
        expect(ids(result.current.tasks)).toEqual(["urgent"]),
      );
    },
  );

  it("withdraws loaded tasks if the next page refuses the current view", async () => {
    const { server, result } = await show({ view: "open" }, many(70));
    expect(result.current.tasks).toHaveLength(50);
    server.read = () =>
      Response.json({ error: "Access refused" }, { status: 403 });
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(0));
    expect(result.current.error).toBe("Access refused");
    expect(result.current.refreshError).toBeNull();
    server.read = undefined;
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.tasks).toHaveLength(50));
  });

  it("a page that arrives after the list was read again is dropped, not added out of place", async () => {
    const all = many(120);
    const { server, result } = await show({ view: "open" }, all);
    server.holdReads = true;
    let more = Promise.resolve();
    act(() => {
      more = result.current.loadMore();
    });
    await waitFor(() => expect(server.heldReads).toHaveLength(1));
    server.holdReads = false;
    server.tasks = all.slice(50);
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.tasks[0]?.id).toBe(all[50]?.id));
    const shown = ids(result.current.tasks);
    await act(async () => {
      server.heldReads[0]?.answer(
        Response.json({ tasks: all.slice(0, 10), next: null }),
      );
      await more;
    });
    expect(ids(result.current.tasks)).toEqual(expect.arrayContaining(shown));
    expect(new Set(ids(result.current.tasks)).size).toBe(
      result.current.tasks.length,
    );
  });

  async function readAgainWhileLoadingMore() {
    const all = many(120);
    const { server, result } = await show({ view: "open" }, all);
    server.holdReads = true;
    let more = Promise.resolve();
    act(() => {
      more = result.current.loadMore();
    });
    await waitFor(() => expect(server.heldReads).toHaveLength(1));
    server.holdReads = false;
    server.tasks = all.filter(({ id }) => id !== "t0060");
    await act(() => result.current.refresh());
    expect(result.current.view?.lanes.list?.next).toBe("after-50");

    const answerLate = async (response: Response) => {
      await act(async () => {
        server.heldReads[0]?.answer(response);
        await more;
      });
    };

    return { all, result, answerLate };
  }

  it("a page asked for before the list was read again never brings back a task the newer list no longer has, even when the first page still ends at the same place", async () => {
    const { all, result, answerLate } = await readAgainWhileLoadingMore();
    await answerLate(
      Response.json({ tasks: all.slice(50, 100), next: "after-100" }),
    );
    expect(ids(result.current.tasks)).toEqual(ids(all.slice(0, 50)));
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(100));
    expect(ids(result.current.tasks)).not.toContain("t0060");
  });

  it.each([
    [
      "a server fault",
      () => Response.json({ error: "Broken" }, { status: 500 }),
    ],
    ["the not-set-up answer", WORKER_REFUSED],
    [
      "a refusal",
      () => Response.json({ error: "Access refused" }, { status: 403 }),
    ],
  ])(
    "a page asked for before the list was read again says nothing about the newer list when it fails with %s",
    async (_name, failed) => {
      const { result, answerLate } = await readAgainWhileLoadingMore();
      await answerLate(failed());
      expect(result.current.tasks).toHaveLength(50);
      expect(result.current.view?.lanes.list?.more).toBe("idle");
      expect(result.current.notSetUp).toBe(false);
    },
  );

  it("a task that moved into the next page while it was read is shown once", async () => {
    const all = many(70);
    const { server, result } = await show({ view: "open" }, all);
    server.read = () =>
      Response.json({ tasks: [all[49], ...all.slice(50)], next: null });
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.tasks).toHaveLength(70));
    expect(ids(result.current.tasks)).toEqual(ids(all));
  });

  it("reading again keeps as many tasks on screen as were loaded, on the list and in each column", async () => {
    const all = many(170);
    const list = await show({ view: "open" }, all);
    await act(() => list.result.current.loadMore());
    await waitFor(() => expect(list.result.current.tasks).toHaveLength(100));
    await act(() => list.result.current.loadMore());
    await waitFor(() => expect(list.result.current.tasks).toHaveLength(150));
    await act(() => list.result.current.refresh());
    expect(list.result.current.tasks.length).toBeGreaterThanOrEqual(150);
    expect(ids(list.result.current.tasks)).toEqual(
      ids(all.slice(0, list.result.current.tasks.length)),
    );
  });

  it("reading the board again keeps a column as deep as it was", async () => {
    const waiting = many(80, { status: "waiting" }, "w");
    const { result } = await show({ view: "board" }, waiting);
    await act(() => result.current.loadMore("waiting"));
    await waitFor(() => expect(result.current.tasks).toHaveLength(50));
    await act(() => result.current.refresh());
    expect(ids(result.current.tasks)).toEqual(ids(waiting.slice(0, 50)));
    expect(result.current.view?.lanes.waiting?.total).toBe(80);
  });
});

describe("a page opened against the server version before this one", () => {
  const older = (tasks: readonly Task[]) => (path: string) =>
    path.includes("/counts?")
      ? Response.json({ error: "Not found" }, { status: 404 })
      : Response.json({ tasks });

  const rows = [
    makeTask({ id: "later", sort_key: 300 }),
    makeTask({ id: "first", sort_key: 100 }),
    makeTask({ id: "done", status: "completed", sort_key: 50 }),
    makeTask({ id: "set-aside", status: "deferred", sort_key: 10 }),
    makeTask({
      id: "due-before-today",
      sort_key: 200,
      due_date: "2020-01-01T00:00:00.000Z",
      priority: "high",
    }),
  ];

  it.each<[string, TaskQuery, string[]]>([
    ["open", { view: "open" }, ["first", "due-before-today", "later"]],
    ["overdue", { view: "overdue" }, ["due-before-today"]],
    ["completed", { view: "completed" }, ["done"]],
    [
      "all",
      { view: "all" },
      ["set-aside", "first", "due-before-today", "later", "done"],
    ],
    ["high priority", { view: "open", priority: "high" }, ["due-before-today"]],
    ["search", { view: "open", search: "LATER" }, ["later"]],
  ])(
    "shows the %s tasks out of the full list it answers",
    async (_name, query, expected) => {
      const server = serveTaskApi();
      server.read = older(rows);

      const { result } = renderHook(() => useTasks({ query }), {
        wrapper: QueryProvider,
      });

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(ids(result.current.tasks)).toEqual(expected);
      expect(result.current.view?.lanes.list?.next).toBeNull();
      expect(result.current.error).toBeNull();
    },
  );

  it("fills the board's columns and says how many tasks are deferred", async () => {
    const server = serveTaskApi();
    server.read = older(rows);

    const { result } = renderHook(() => useTasks(), {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    const lanes = result.current.view?.lanes;
    expect(ids(lanes?.not_started?.tasks ?? [])).toEqual([
      "first",
      "due-before-today",
      "later",
    ]);
    expect(lanes?.not_started?.total).toBe(3);
    expect(ids(lanes?.completed?.tasks ?? [])).toEqual(["done"]);
    expect(result.current.view?.deferred).toBe(1);
    await waitFor(() => expect(result.current.counts).toBe("unavailable"), {
      timeout: 4000,
    });
  });
});
