import { randomUUID } from "node:crypto";

import { serverEnv } from "@asym/env";
import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { runChunkEvent } from "../../../../../packages/api/src/workflows/chunk-job";
import type { recoverStaleChunks } from "../../../../../packages/api/src/workflows/chunk-recovery";
import {
  createChunkContinuation,
  createDispatchRecoveryScan,
} from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";
import type { requestWaitingImports } from "../../../../../packages/api/src/workflows/waiting-imports";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "chunk-fixture");
});

const chunks = {
  scanned: 2,
  dispatched: 1,
  failed: 0,
  abandoned: 1,
  skipped: 0,
};

const refunds = { scanned: 0, adopted: 0, failed: 0, outcomes: [] };

const receivedMail = {
  resumed: 0,
  found: 0,
  originals: 0,
  lookups: 0,
  failed: 0,
  complete: true,
};

const ledger = {
  retried: 0,
  scanned: 0,
  dispatched: 0,
  failed: 0,
  deadLettered: 0,
  skippedClaimed: 0,
};

const trim = vi.fn<typeof fetch>(async (input, init) => {
  const { origin, pathname } = new URL(new Request(input, init).url);

  if (
    origin !== serverEnv.NEXT_PUBLIC_SUPABASE_URL ||
    pathname !== "/rest/v1/rpc/trim_sign_in_windows"
  ) {
    throw new Error("Unexpected request");
  }

  return Response.json(0);
});

const client = createFakeSupabaseClient(trim);
const requireClient = vi.fn(() => client);
const recoverChunks = vi.fn<typeof recoverStaleChunks>();
const sweep = vi.fn(async () => refunds);
const requestWaiting = vi.fn<typeof requestWaitingImports>();
const reportWaitingFailure = vi.fn<() => void>();
const run = vi.fn<typeof runChunkEvent<string>>();

const scanFunction = createDispatchRecoveryScan({
  recoverIdentity: async () => undefined,
  trimCredentials: async () => 0,
  recoverMail: async () => receivedMail,
  requestSweeps: async () => ({ requested: 0, failed: 0 }),
  requireClient,
  scan: async () => ledger,
  sweep,
  recoverChunks,
  requestWaiting,
  reportWaitingFailure,
});

async function execute(
  engine: InngestTestEngine,
): Promise<{ result?: unknown; error?: unknown }> {
  return await engine.execute().catch((error: unknown) => ({ error }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", trim);
  recoverChunks.mockReset().mockResolvedValue(chunks);
  requestWaiting.mockReset().mockResolvedValue({ requested: 1, failed: 0 });
  run.mockReset().mockResolvedValue({ outcome: "not_acquired" });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("chunk recovery inside the dispatch recovery scan (AL-2547)", () => {
  it("recovers lost chunks on each tick with the client of that tick", async () => {
    const { result } = await execute(
      new InngestTestEngine({ function: scanFunction }),
    );

    expect(result).toEqual({ ...ledger, chunks, refunds, receivedMail });
    expect(requireClient).toHaveBeenCalledExactlyOnceWith("workflow_recovery");
    expect(recoverChunks).toHaveBeenCalledExactlyOnceWith({ client });
    expect(requestWaiting).toHaveBeenCalledExactlyOnceWith({ client });
    expect(reportWaitingFailure).not.toHaveBeenCalled();
  });

  it.each(["finishes", "fails"])(
    "asks for waiting imports only after chunk recovery %s",
    async (outcome) => {
      const calls: string[] = [];
      recoverChunks.mockImplementation(async () => {
        await Promise.resolve();
        calls.push("chunks settled");

        if (outcome === "fails") {
          throw new Error("lease read failed");
        }

        return chunks;
      });
      requestWaiting.mockImplementation(async () => {
        calls.push("waiting");

        return { requested: 0, failed: 0 };
      });

      const { error } = await execute(
        new InngestTestEngine({ function: scanFunction }),
      );

      expect(calls).toEqual(["chunks settled", "waiting"]);

      expect(error !== undefined).toBe(outcome === "fails");
    },
  );

  it.each([
    ["can't be asked for", new Error("database unavailable")],
    ["can't be sent", { requested: 0, failed: 1 }],
  ])(
    "reports waiting imports that %s, and does the other work (AL-2571)",
    async (_problem, answer) => {
      requestWaiting.mockImplementation(async () => {
        if (answer instanceof Error) {
          throw answer;
        }

        return await Promise.resolve(answer);
      });

      const { result } = await execute(
        new InngestTestEngine({ function: scanFunction }),
      );

      expect(result).toEqual({ ...ledger, chunks, refunds, receivedMail });
      expect(reportWaitingFailure).toHaveBeenCalledOnce();
    },
  );

  it("fails the tick when the chunk recovery fails, after the other work", async () => {
    recoverChunks.mockRejectedValue(new Error("lease read failed"));

    const { error } = await execute(
      new InngestTestEngine({ function: scanFunction }),
    );

    expect(error).toHaveProperty(
      "message",
      expect.stringContaining("lease read failed"),
    );
    expect(sweep).toHaveBeenCalledOnce();
  });
});

describe("the chunk continuation function (AL-2547)", () => {
  it("hands the event and its attempt to the driver", async () => {
    const data = { dispatchRequestId: randomUUID() };

    const { result } = await execute(
      new InngestTestEngine({
        function: createChunkContinuation({ requireClient, jobs: [], run }),
        events: [{ name: "workflows/chunk.requested", data }],
      }),
    );

    expect(result).toEqual({ outcome: "not_acquired" });
    expect(requireClient).toHaveBeenCalledExactlyOnceWith("workflow_chunk");
    expect(run).toHaveBeenCalledExactlyOnceWith(
      { client, jobs: [] },
      expect.objectContaining(data),
      0,
    );
  });

  it("refuses every subject while no job is registered", async () => {
    const { error } = await execute(
      new InngestTestEngine({
        function: createChunkContinuation({ requireClient }),
        events: [
          {
            name: "workflows/chunk.requested",
            data: {
              tenantId: randomUUID(),
              workflowName: "workflows/chunk.requested",
              schemaVersion: 1,
              subject: { type: "fixture_record", id: "1" },
              dispatchRequestId: randomUUID(),
              context: { planRevision: 1, chunk: 1 },
            },
          },
        ],
      }),
    );

    expect(error).toHaveProperty(
      "message",
      expect.stringContaining("workflow_chunk_job_unknown"),
    );
  });
});
