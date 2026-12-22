import { callerHeaders, offlineCaller } from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { mapMissionaryTask } from "../../src/missionary-portal/model";
import { PATCH } from "../../src/missionary-portal/task";
import {
  createMissionaryTasksGetHandler,
  POST,
} from "../../src/missionary-portal/tasks";

const taskId = "00000000-0000-4000-8000-000000000004";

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
});
