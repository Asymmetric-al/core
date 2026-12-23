import { callerHeaders, offlineCaller } from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { mapMissionaryTask } from "../../src/missionary-portal/model";
import { PATCH } from "../../src/missionary-portal/task";
import { GET as GET_COUNTS } from "../../src/missionary-portal/task-counts";
import {
  createMissionaryTasksGetHandler,
  GET,
  POST,
} from "../../src/missionary-portal/tasks";

const taskId = "00000000-0000-4000-8000-000000000004";

const SEEDED_ID = "94000000-0000-0000-0000-000000000001";

const PLACE = {
  before_id: SEEDED_ID,
  after_id: null,
};

const DAY_START = "2026-12-23T00:00:00.000Z";
const DAY_END = "2026-12-24T00:00:00.000Z";

const DATABASE_CURSOR = {
  done: false,
  sort: 100,
  created: "2026-12-01T10:00:00.123456+00:00",
  id: SEEDED_ID,
};

const CARD = {
  id: taskId,
  donor_id: null,
  title: "Call",
  description: "First part",
  description_cut: true,
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 100,
  due_date: null,
  completed_at: null,
  created_at: "2026-12-01T10:00:00.123456+00:00",
  updated_at: null,
  donor_named: false,
  donor_name: null,
  donor_email: null,
  donor_avatar_url: null,
};

const COUNTS = {
  by_status: {
    not_started: 4,
    in_progress: 1,
    waiting: 0,
    completed: 9,
    deferred: 2,
  },
  overdue: 2,
  due_today: 1,
  oldest_overdue: { id: taskId, title: "Call", due_date: DAY_START },
};

const pageResponseSchema = z.object({
  tasks: z.array(z.looseObject({ id: z.string() })),
  next: z.string(),
});

const tasksResponseSchema = z.object({
  tasks: z.array(z.looseObject({ id: z.string(), title: z.string() })),
});

function request(method: string, body: unknown) {
  return new NextRequest("https://app.test/api/missionary/tasks", {
    method,
    body: JSON.stringify(body),
    headers: {
      ...callerHeaders("missionary"),
      "content-type": "application/json",
    },
  });
}

function read(query: string) {
  return new NextRequest(`https://app.test/api/missionary/tasks?${query}`, {
    headers: callerHeaders("missionary"),
  });
}

function answerTasks(answers: Record<string, () => Response> = {}) {
  const calls: { name: string; body: unknown }[] = [];
  offlineCaller(
    async (url, req) => {
      const name = url.pathname.replace("/rest/v1/rpc/", "");
      calls.push({ name, body: await req.json() });

      return (
        answers[name]?.() ??
        Response.json(
          name === "missionary_task_sort_key"
            ? 12.25
            : { id: taskId, title: "task", sort_key: 12.25, donor: null },
        )
      );
    },
    { role: "missionary" },
  );

  return calls;
}

describe("missionary task routes (AL-2678)", () => {
  it("lists a task without adding the caller's login to the row or response", async () => {
    const calls: string[] = [];
    offlineCaller(
      async (url, req) => {
        calls.push(`${url.pathname}?id=${url.searchParams.get("id")}`);
        await expect(req.json()).resolves.toEqual({});

        return Response.json(
          url.searchParams.has("id")
            ? []
            : [{ id: taskId, title: "Call", donor_id: null, sort_key: 1 }],
        );
      },
      { role: "missionary" },
    );

    const mapper = vi.fn(mapMissionaryTask<string>);
    const getHandler = createMissionaryTasksGetHandler({ mapTask: mapper });
    const response = await getHandler(request("GET", undefined));
    expect(mapper.mock.calls[0]?.[0]).toMatchObject({ id: taskId });
    expect(mapper.mock.calls[0]?.[0]).not.toHaveProperty("missionary_id");
    expect(calls).toEqual([
      "/rest/v1/rpc/missionary_own_tasks?id=null",
      `/rest/v1/rpc/missionary_own_tasks?id=gt.${taskId}`,
    ]);
    const { tasks } = tasksResponseSchema.parse(await response.json());
    expect(tasks).toMatchObject([{ id: taskId, title: "Call" }]);
    expect(tasks[0]).not.toHaveProperty("missionary_id");
  });

  it.each([
    ["POST", () => POST(request("POST", { title: "task", sort_key: 15.5 }))],
    [
      "PATCH",
      () =>
        PATCH(request("PATCH", { sort_key: 15.5 }), {
          params: Promise.resolve({ taskId }),
        }),
    ],
  ])(
    "%s preserves the fractional midpoint and selects only task fields",
    async (_, call) => {
      const writes: { path: string; body: unknown; select: string[] }[] = [];
      offlineCaller(
        async (url, req) => {
          writes.push({
            path: url.pathname,
            body: await req.json(),
            select: url.searchParams.get("select")?.split(",") ?? [],
          });

          return Response.json({
            id: taskId,
            title: "task",
            sort_key: 15.5,
            donor: null,
          });
        },
        { role: "missionary" },
      );
      const response = await call();
      expect(response.status).toBeLessThan(300);
      expect(writes).toHaveLength(1);
      expect(writes[0]?.path).toBe("/rest/v1/rpc/write_missionary_task");
      expect(writes[0]?.body).toMatchObject({ p_patch: { sort_key: 15.5 } });
      expect(writes[0]?.select).toEqual([
        "id",
        "donor_id",
        "title",
        "description",
        "task_type",
        "status",
        "priority",
        "sort_key",
        "due_date",
        "completed_at",
        "created_at",
        "updated_at",
      ]);
    },
  );

  it.each([
    [
      "POST",
      { title: "task", status: "waiting" },
      null,
      () =>
        POST(
          request("POST", { title: "task", status: "waiting", place: PLACE }),
        ),
    ],
    [
      "PATCH",
      { status: "waiting" },
      taskId,
      () =>
        PATCH(request("PATCH", { status: "waiting", place: PLACE }), {
          params: Promise.resolve({ taskId }),
        }),
    ],
  ])(
    "%s asks the database for the key of a place and never stores the place",
    async (_, patch, movedId, call) => {
      const calls = answerTasks();
      expect((await call()).status).toBeLessThan(300);
      expect(calls.map(({ name }) => name)).toEqual([
        "missionary_task_sort_key",
        "write_missionary_task",
      ]);
      expect(calls[0]?.body).toEqual({
        p_status: "waiting",
        p_task_id: movedId,
        p_before_id: PLACE.before_id,
        p_after_id: null,
      });
      expect(calls[1]?.body).toMatchObject({
        p_patch: { ...patch, sort_key: 12.25 },
      });
      expect(calls[1]?.body).not.toHaveProperty("p_patch.place");
    },
  );

  it("puts a new task with no place and no key at the end of the list", async () => {
    const calls = answerTasks();
    expect((await POST(request("POST", { title: "task" }))).status).toBe(201);
    expect(calls[0]).toEqual({
      name: "missionary_task_sort_key",
      body: {
        p_status: "not_started",
        p_task_id: null,
        p_before_id: null,
        p_after_id: null,
      },
    });
  });

  it.each([
    [
      "a new task with a place and a key",
      () =>
        POST(request("POST", { title: "task", place: PLACE, sort_key: 1.5 })),
    ],
    [
      "a move with a place and a key",
      () =>
        PATCH(
          request("PATCH", { status: "waiting", place: PLACE, sort_key: 1.5 }),
          { params: Promise.resolve({ taskId }) },
        ),
    ],
    [
      "a move with a place and no column",
      () =>
        PATCH(request("PATCH", { place: PLACE }), {
          params: Promise.resolve({ taskId }),
        }),
    ],
  ])("refuses %s before it asks the database", async (_, call) => {
    const calls = answerTasks();
    expect((await call()).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("saves nothing when a neighbour of the place is gone", async () => {
    const calls = answerTasks({
      missionary_task_sort_key: () =>
        Response.json({ code: "P0002", message: "gone" }, { status: 400 }),
    });

    const response = await PATCH(
      request("PATCH", { status: "waiting", place: PLACE }),
      { params: Promise.resolve({ taskId }) },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: "Your task list has changed. Refresh it and try again.",
    });
    expect(calls.map(({ name }) => name)).toEqual(["missionary_task_sort_key"]);
  });
});

describe("missionary task pages", () => {
  it("passes the view, the filters and the place after the last page on to the database", async () => {
    const calls = answerTasks({
      missionary_task_page: () =>
        Response.json({ tasks: [CARD], next: DATABASE_CURSOR }),
    });

    const first = await GET(read("view=open"));
    expect(first.status).toBe(200);
    const page = pageResponseSchema.parse(await first.json());
    expect(page.tasks).toMatchObject([
      { id: taskId, title: "Call", description_cut: true, donor: null },
    ]);

    const query = new URLSearchParams({
      view: "overdue",
      type: "call",
      priority: "high",
      donorId: SEEDED_ID,
      search: "50%_",
      dayStart: DAY_START,
      dayEnd: DAY_END,
      cursor: page.next,
      limit: "20",
    });

    expect((await GET(read(query.toString()))).status).toBe(200);
    expect(calls[1]).toEqual({
      name: "missionary_task_page",
      body: {
        p_view: "overdue",
        p_type: "call",
        p_priority: "high",
        p_donor_id: SEEDED_ID,
        p_search: "50%_",
        p_day_start: DAY_START,
        p_day_end: DAY_END,
        p_after: DATABASE_CURSOR,
        p_limit: 20,
      },
    });
  });

  it("answers a board with a page and a full count for each column", async () => {
    const column = { tasks: [CARD], next: DATABASE_CURSOR, total: 26 };
    const empty = { tasks: [], next: null, total: 0 };
    answerTasks({
      missionary_task_page: () =>
        Response.json({
          columns: {
            not_started: column,
            in_progress: empty,
            waiting: empty,
            completed: empty,
          },
          deferred: 3,
        }),
    });
    const response = await GET(read("view=board"));
    const cursor: unknown = expect.any(String);
    await expect(response.json()).resolves.toMatchObject({
      columns: {
        not_started: {
          tasks: [{ id: taskId }],
          next: cursor,
          total: 26,
        },
        in_progress: { tasks: [], next: null, total: 0 },
      },
      deferred: 3,
    });
  });

  it.each([
    ["an unknown view", "view=everything"],
    ["more than 100 tasks", "view=open&limit=101"],
    ["a cursor that is not one of ours", "view=open&cursor=bm90LWpzb24"],
    [
      "a cursor with a field of its own",
      `view=open&cursor=${Buffer.from(
        JSON.stringify({ done: false, worker: taskId }),
      ).toString("base64url")}`,
    ],
    ["a day that is not a time", "view=overdue&dayStart=today&dayEnd=today"],
  ])("refuses %s before it asks the database", async (_, query) => {
    const calls = answerTasks();
    expect((await GET(read(query))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("answers 400 when the database refuses the request, 500 when its answer is unusable", async () => {
    answerTasks({
      missionary_task_page: () =>
        Response.json({ code: "22023", message: "no day" }, { status: 400 }),
    });
    expect((await GET(read("view=today"))).status).toBe(400);
    answerTasks({ missionary_task_page: () => Response.json({ tasks: null }) });
    expect((await GET(read("view=open"))).status).toBe(500);
  });
});

describe("missionary task counts", () => {
  it("counts for the worker's own day and one donor", async () => {
    const calls = answerTasks({
      missionary_task_counts: () => Response.json(COUNTS),
    });

    const response = await GET_COUNTS(
      read(`dayStart=${DAY_START}&dayEnd=${DAY_END}&donorId=${SEEDED_ID}`),
    );

    await expect(response.json()).resolves.toEqual(COUNTS);
    expect(calls).toEqual([
      {
        name: "missionary_task_counts",
        body: {
          p_day_start: DAY_START,
          p_day_end: DAY_END,
          p_donor_id: SEEDED_ID,
        },
      },
    ]);
  });

  it("refuses a count without a day and never turns an unusable count into zero", async () => {
    const calls = answerTasks({
      missionary_task_counts: () => Response.json({ overdue: null }),
    });

    expect((await GET_COUNTS(read(""))).status).toBe(400);
    expect(calls).toEqual([]);
    expect(
      (await GET_COUNTS(read(`dayStart=${DAY_START}&dayEnd=${DAY_END}`)))
        .status,
    ).toBe(500);
  });
});
