import { callerHeaders, offlineCaller } from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { DELETE, PATCH } from "../../src/missionary-portal/task";
import { GET as GET_RECEIPT } from "../../src/missionary-portal/task-receipt";
import { POST } from "../../src/missionary-portal/tasks";

const taskId = "00000000-0000-4000-8000-000000000004";
const neighbour = "94000000-0000-0000-0000-000000000001";
const key = "5f0c2f0a-7f56-4d0c-9d7a-0c8a3b0f1a11";

const STORED = {
  id: taskId,
  donor_id: null,
  title: "Newest title",
  description: null,
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 12.25,
  due_date: null,
  completed_at: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-02T10:00:00Z",
  row_version: 4,
};

const DONE = {
  outcome: "done",
  task_id: taskId,
  row_version: 4,
  task: STORED,
};

type Sent = { body?: unknown; key?: string | null };

function request(method: string, { body, key: sentKey = key }: Sent = {}) {
  const headers = new Headers(callerHeaders("missionary"));
  headers.set("content-type", "application/json");

  if (sentKey !== null) {
    headers.set("idempotency-key", sentKey);
  }

  return new NextRequest("https://app.test/api/missionary/tasks", {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
  });
}

const ofTask = { params: Promise.resolve({ taskId }) };

const create = (body: unknown, sentKey?: string | null) =>
  POST(request("POST", { body, key: sentKey }));

const change = (body: unknown, sentKey?: string | null) =>
  PATCH(request("PATCH", { body, key: sentKey }), ofTask);

const remove = (body: unknown, sentKey?: string | null) =>
  DELETE(request("DELETE", { body, key: sentKey }), ofTask);

const receipt = (sentKey: string) =>
  GET_RECEIPT(request("GET", { key: null }), {
    params: Promise.resolve({ key: sentKey }),
  });

function answerWith(answer: () => Response) {
  const calls: { name: string; body: unknown }[] = [];
  offlineCaller(
    async (url, req) => {
      calls.push({
        name: url.pathname.replace("/rest/v1/rpc/", ""),
        body: await req.json(),
      });

      return answer();
    },
    { role: "missionary" },
  );

  return calls;
}

const failure =
  (error: { code: string; hint?: string; message?: string }) => () =>
    Response.json({ message: "refused", ...error }, { status: 400 });

describe("missionary task commands (AL-2070)", () => {
  it("creates with the caller's key and the details as sent, and answers the stored task", async () => {
    const calls = answerWith(() => Response.json(DONE));

    const response = await create(
      {
        title: " Call Ana ",
        status: "completed",
        place: { before_id: neighbour, after_id: null },
      },
      key.toUpperCase(),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      task: { id: taskId, title: "Newest title", row_version: 4 },
    });
    expect(calls).toMatchObject([
      {
        name: "missionary_task_command",
        body: {
          p_command_id: key,
          p_operation: "create",
          p_patch: {
            title: "Call Ana",
            task_type: "to_do",
            status: "completed",
            priority: "none",
          },
          p_place: { before_id: neighbour, after_id: null },
        },
      },
    ]);
    expect(calls[0]?.body).not.toHaveProperty("p_patch.completed_at");
    expect(calls[0]?.body).not.toHaveProperty("p_patch.sort_key");
  });

  it("changes and deletes the version the person saw", async () => {
    const calls = answerWith(() => Response.json(DONE));
    const changed = await change({ status: "completed", expectedVersion: 3 });
    expect(changed.status).toBe(200);
    await expect(changed.json()).resolves.toMatchObject({
      task: { row_version: 4 },
      rowVersion: 4,
    });
    const removed = await remove({ expectedVersion: 4 });
    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toEqual({ success: true });
    expect(calls.map(({ body }) => body)).toMatchObject([
      {
        p_command_id: key,
        p_operation: "update",
        p_task_id: taskId,
        p_expected_version: 3,
        p_patch: { status: "completed" },
      },
      { p_operation: "delete", p_task_id: taskId, p_expected_version: 4 },
    ]);
    expect(calls[0]?.body).not.toHaveProperty("p_patch.expectedVersion");
    expect(calls[0]?.body).not.toHaveProperty("p_patch.completed_at");
  });

  it.each([
    ["create", () => create({ title: "Call" }, null)],
    ["edit", () => change({ title: "Call", expectedVersion: 1 }, null)],
    ["delete", () => remove({ expectedVersion: 1 }, null)],
    ["a key that is no UUID", () => create({ title: "Call" }, "again")],
  ])("refuses a command without a key: %s", async (_, call) => {
    const calls = answerWith(() => Response.json(DONE));
    const response = await call();
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "idempotency_key_required",
    });
    expect(calls).toEqual([]);
  });

  it.each([
    "tenant_id",
    "ministry_assignment_id",
    "missionary_id",
    "work_class",
    "meaning_revision",
    "row_version",
    "completed_at",
    "deleted_at",
    "is_auto_generated",
  ])("refuses %s from the browser and writes nothing", async (field) => {
    const calls = answerWith(() => Response.json(DONE));
    expect((await create({ title: "Call", [field]: null })).status).toBe(400);
    expect(
      (await change({ title: "Call", expectedVersion: 1, [field]: null }))
        .status,
    ).toBe(400);
    expect((await remove({ expectedVersion: 1, [field]: null })).status).toBe(
      400,
    );
    expect(calls).toEqual([]);
  });

  it.each([undefined, null, 0, 1.5, "1"])(
    "refuses a change that names version %s",
    async (expectedVersion) => {
      const calls = answerWith(() => Response.json(DONE));
      expect((await change({ title: "Call", expectedVersion })).status).toBe(
        400,
      );
      expect((await remove({ expectedVersion })).status).toBe(400);
      expect(calls).toEqual([]);
    },
  );

  it("answers a repeated change with the version it made, beside the task as it is now", async () => {
    answerWith(() => Response.json({ ...DONE, row_version: 2 }));
    const response = await change({ status: "completed", expectedVersion: 1 });
    await expect(response.json()).resolves.toMatchObject({
      task: { row_version: 4 },
      rowVersion: 2,
    });
  });

  it.each([
    ["edit", () => change({ title: "Call" })],
    ["edit with null", () => change({ title: "Call", expectedVersion: null })],
    ["delete", () => remove({})],
  ])("tells a page that names no version to refresh: %s", async (_, send) => {
    const calls = answerWith(() => Response.json(DONE));
    const response = await send();
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "expected_version_required",
      error: "This page is out of date. Refresh it and try again.",
    });
    expect(calls).toEqual([]);
  });

  it("answers a task that was changed in between with its newest version", async () => {
    for (const send of [
      () => change({ title: "Mine", expectedVersion: 1 }),
      () => remove({ expectedVersion: 1 }),
    ]) {
      answerWith(() => Response.json({ ...DONE, outcome: "changed" }));
      const response = await send();
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "task_changed",
        error:
          "This task was changed in the meantime. Nothing of yours was saved.",
        task: { id: taskId, title: "Newest title", row_version: 4 },
      });
    }
  });

  it("answers 404 for a task that is not the caller's", async () => {
    for (const send of [
      () => change({ title: "Mine", expectedVersion: 1 }),
      () => remove({ expectedVersion: 1 }),
      () => create({ title: "Call", donor_id: taskId }),
    ]) {
      answerWith(() => Response.json({ outcome: "not_found" }));
      const response = await send();
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({
        code: "task_not_found",
      });
    }
  });

  it.each([
    [
      { code: "23505", hint: "task_command_key" },
      409,
      { code: "idempotency_conflict" },
    ],
    [
      { code: "P0002" },
      409,
      { error: "Your task list has changed. Refresh it and try again." },
    ],
    [{ code: "22023" }, 400, {}],
    [{ code: "42501" }, 403, {}],
  ])(
    "turns the database's refusal %j into %i",
    async (refusal, status, body) => {
      answerWith(failure(refusal));
      const response = await create({ title: "Call" });
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject(body);
    },
  );

  it("says a repeated create of a task deleted since has no task", async () => {
    answerWith(() => Response.json({ ...DONE, task: null }));
    const response = await create({ title: "Call" });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ task: null });
  });

  it("reads a receipt by its key and hides every other one", async () => {
    const calls = answerWith(() =>
      Response.json({
        status: "succeeded",
        task_id: taskId,
        row_version: 1,
        task: STORED,
      }),
    );

    const found = await receipt(key);
    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toMatchObject({
      status: "succeeded",
      taskId,
      rowVersion: 1,
      task: { title: "Newest title", row_version: 4 },
    });
    expect(calls).toMatchObject([
      { name: "missionary_task_receipt", body: { p_command_id: key } },
    ]);

    for (const answer of [
      () => Response.json(null),
      failure({ code: "42501", message: "no membership" }),
    ]) {
      answerWith(answer);
      const hidden = await receipt(key);
      expect(hidden.status).toBe(404);
      await expect(hidden.json()).resolves.toMatchObject({
        code: "receipt_not_found",
      });
    }

    const none = answerWith(() => Response.json(null));
    expect((await receipt("not-a-key")).status).toBe(404);
    expect(none).toEqual([]);
  });
});
