import { withRequestStore } from "../../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { NextRequest } from "next/server";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { GET, POST } from "../../../../../packages/api/src/admin/crm/imports";
import type { Status } from "../../../../../packages/api/src/admin/crm/imports/contract";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "../admin/organization-funds-fixture";

const url = "http://localhost:3030/api/admin/crm/imports";
const eventSchema = z.object({ id: z.string().min(1) });
const p_batch_id = randomUUID();
const p_reason = "Reviewed with Dana Holt";
const rpc = vi.fn<Parameters<typeof rpcFetch>[1]>();
const later: (() => Promise<void>)[] = [];

const p_expected = {
  counts: { worker: 0, fund: 0, donor: 0, gift: 1 },
  totals: { [`${randomUUID()}/usd`]: "1050" },
  created: 1,
  unchanged: 0,
};

const active: Status = {
  batch_id: p_batch_id,
  state: "committing",
  phase: "apply",
  cursor: 0,
  digest: null,
  expected: null,
  actual: null,
  rejected: 0,
  errors: [],
  problem: null,
  reverse_until: null,
  discard_at: null,
  discarded: false,
  purge_problem: null,
  source: "old-crm",
  created_at: "2026-12-22T10:00:00Z",
  legal_entities: {},
  reversal: null,
  addresses: null,
};

interface Command {
  method: string;
  args: object;
  status: Status;
}

const commit: Command = {
  method: "commit_import",
  args: { p_batch_id, p_reason, p_digest: "a".repeat(64), p_expected },
  status: active,
};

const resume: Command = {
  method: "resume_import",
  args: { p_batch_id, p_reason, p_phase: "apply" },
  status: { ...active, cursor: 212 },
};

const commands: Command[] = [
  {
    method: "start_import_dry_run",
    args: { p_batch_id },
    status: { ...active, state: "validating", phase: "validate" },
  },
  commit,
  {
    method: "reverse_import",
    args: { p_batch_id, p_reason, p_action: "reverse" },
    status: { ...active, state: "reversing", phase: "reverse" },
  },
  {
    method: "reverse_import",
    args: { p_batch_id, p_reason, p_action: "stop" },
    status: { ...active, state: "reversing", phase: "reverse" },
  },
  resume,
];

function recordSends() {
  return vi.spyOn(inngest, "send").mockResolvedValue({ ids: ["event"] });
}

let send: ReturnType<typeof recordSends>;

beforeEach(() => {
  vi.stubGlobal("fetch", rpcFetch(administrator, rpc));
  send = recordSends();
});

afterEach(() => {
  later.length = 0;
  rpc.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function answer(request: NextRequest) {
  return await withRequestStore(request, async () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);
    vi.spyOn(work.afterContext, "after").mockImplementation((task) => {
      if (task instanceof Promise) {
        throw new TypeError("Expected work that starts after the response");
      }

      later.push(async () => {
        await task();
      });
    });

    return await (request.method === "GET" ? GET(request) : POST(request));
  });
}

async function run({ method, args }: Pick<Command, "method" | "args">) {
  return await answer(
    new NextRequest(url, {
      method: "POST",
      headers: {
        ...callerHeaders(administrator),
        "content-type": "application/json",
      },
      body: JSON.stringify({ method, args }),
    }),
  );
}

async function runLater() {
  for (const task of later.splice(0)) {
    await task();
  }
}

async function eventId(command: Command, status: Status) {
  rpc.mockResolvedValueOnce({ data: status, error: null });
  expect((await run(command)).status).toBe(200);
  await runLater();

  const sent = eventSchema.parse(send.mock.calls.at(-1)?.[0]);

  return sent.id;
}

test.each(commands)(
  "$method asks the worker to start once the answer is out, with identifiers only",
  async (command) => {
    rpc.mockResolvedValueOnce({ data: command.status, error: null });

    const response = await run(command);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(command.status);
    expect(send).not.toHaveBeenCalled();

    await runLater();

    expect(send).toHaveBeenCalledExactlyOnceWith({
      id: expect.any(String) as unknown,
      name: "imports/run.requested",
      data: {
        tenantId: administrator.tenantId,
        workflowName: "imports/run.requested",
        schemaVersion: 1,
        subject: { type: "import_batch", id: p_batch_id },
      },
    });
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/Dana|1050|old-crm/);
  },
);

test.each(["confirm", "withdraw"])(
  "passes %s of an import's addresses to the command and starts no work",
  async (p_action) => {
    const command: Command = {
      method: "confirm_import_addresses",
      args: { p_batch_id, p_reason, p_action },
      status: {
        ...active,
        addresses: { confirmed_at: "2026-12-24T10:00:00Z", withdrawn_at: null },
      },
    };

    rpc.mockResolvedValueOnce({ data: command.status, error: null });
    const response = await run(command);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(command.status);
    expect(rpc).toHaveBeenCalledWith("confirm_import_addresses", command.args);
    await runLater();
    expect(send).not.toHaveBeenCalled();
  },
);

test.each<[string, object]>([
  ["an unknown action", { p_batch_id, p_reason, p_action: "send" }],
  ["an empty reason", { p_batch_id, p_reason: " ", p_action: "confirm" }],
  [
    "another key",
    { p_batch_id, p_reason, p_action: "confirm", p_tenant_id: p_batch_id },
  ],
])(
  "refuses a confirmation with %s before the command",
  async (_label, args) => {
    const response = await run({ method: "confirm_import_addresses", args });

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  },
);

test.each(commands)(
  "a refused $method asks for nothing",
  async ({ method, args }) => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55000", message: "private" },
    });

    expect((await run({ method, args })).status).toBe(409);
    expect(later).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  },
);

test("reading a batch asks for nothing", async () => {
  rpc.mockResolvedValueOnce({ data: active, error: null });

  const response = await answer(
    new NextRequest(`${url}?batch_id=${p_batch_id}`, {
      headers: callerHeaders(administrator),
    }),
  );

  expect(response.status).toBe(200);
  expect(later).toEqual([]);
});

test("a request that cannot be sent leaves the command done and keeps the provider's words out of the log", async () => {
  const log = vi.spyOn(console, "error").mockReturnValue(undefined);
  send.mockRejectedValue(new Error("raw provider key"));
  rpc.mockResolvedValueOnce({ data: active, error: null });

  const response = await run(commit);

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual(active);
  await expect(runLater()).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledExactlyOnceWith("[imports] run_not_requested");
});

test("a repeated command asks with the same event, and a new step with another", async () => {
  const first = await eventId(commit, active);

  await expect(eventId(commit, active)).resolves.toBe(first);
  await expect(eventId(resume, active)).resolves.not.toBe(first);

  const resumed = await eventId(resume, resume.status);

  await expect(eventId(resume, resume.status)).resolves.toBe(resumed);
  await expect(
    eventId(resume, { ...resume.status, cursor: 300 }),
  ).resolves.not.toBe(resumed);
  await expect(
    eventId(resume, {
      ...resume.status,
      state: "validating",
      phase: "validate",
    }),
  ).resolves.not.toBe(resumed);
});
