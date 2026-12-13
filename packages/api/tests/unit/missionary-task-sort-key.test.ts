import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mapMissionaryTask } from "../../src/missionary-portal/model";

const fake = vi.hoisted(() => ({ rpc: vi.fn() }));

const auth = {
  profileId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-000000000002",
  assignment: { assignmentId: "00000000-0000-4000-8000-000000000003" },
};

const taskId = "00000000-0000-4000-8000-000000000004";

vi.mock("../../src/shared/with-operation", () => ({
  withOperation:
    (handler: (ctx: unknown, routeContext?: unknown) => Promise<Response>) =>
    (request: NextRequest, routeContext?: unknown) =>
      handler(
        { sessionClient: { rpc: fake.rpc }, auth, request },
        routeContext,
      ),
}));

import { PATCH } from "../../src/missionary-portal/task";
import {
  createMissionaryTasksGetHandler,
  POST,
} from "../../src/missionary-portal/tasks";

function request(method: string, body: unknown) {
  return new NextRequest("https://app.test/api/missionary/tasks", {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("missionary task routes (AL-2678)", () => {
  const select = vi.fn((_columns: string) => ({
    single: async () => ({
      data: { id: taskId, title: "task", sort_key: 15.5, donor: null },
      error: null,
    }),
  }));

  beforeEach(() => {
    fake.rpc.mockReset();
    fake.rpc.mockReturnValue({ select });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists a task without adding the caller's login to the row or response", async () => {
    fake.rpc.mockReturnValue({
      order: vi.fn().mockReturnThis(),
      data: [{ id: taskId, title: "Call", donor_id: null, sort_key: 1 }],
      error: null,
    });

    const mapper = vi.fn(mapMissionaryTask);
    const getHandler = createMissionaryTasksGetHandler({ mapTask: mapper });
    const response = await getHandler(request("GET", undefined));
    expect(mapper.mock.calls[0]?.[0]).toMatchObject({ id: taskId });
    expect(mapper.mock.calls[0]?.[0]).not.toHaveProperty("missionary_id");
    expect(fake.rpc).toHaveBeenCalledWith("missionary_own_tasks");
    const { tasks } = await response.json();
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
      const response = await call();
      expect(response.status).toBeLessThan(300);
      expect(fake.rpc).toHaveBeenCalledWith(
        "write_missionary_task",
        expect.objectContaining({
          p_patch: expect.objectContaining({ sort_key: 15.5 }),
        }),
      );
      expect(select).toHaveBeenCalledOnce();
      expect(select.mock.calls[0]?.[0].split(/,\s*/)).toEqual([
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
