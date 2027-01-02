import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import type { captureError } from "@asym/lib/monitoring/sentry";
import { InngestTestEngine } from "@inngest/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createLegalHoldJob } from "../../../../packages/api/src/admin/imports-migration/legal-hold-job";
import type { RetentionStorage } from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import { createRetentionSweepJob } from "../../../../packages/api/src/admin/imports-migration/retention-sweep-job";
import { createDispatchRecoveryScan } from "../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";
import type { RequestWorkflowDispatchDeps } from "../../../../packages/api/src/workflows/ledger";
import {
  reportSweepRequestFailure,
  requestImportSweeps,
} from "../../../../packages/api/src/workflows/sweep-requests";
import {
  CELL_VALUE,
  databaseError,
  recordedTelemetry,
} from "../issue-2545/harness";
import { storageDouble } from "./storage-double";

const NOW = "2027-03-01T00:00:00+00:00";

type Dispatcher = NonNullable<RequestWorkflowDispatchDeps["dispatcher"]>;

const ledgerRow = (tenantId: string) => ({
  id: randomUUID(),
  tenant_id: tenantId,
  product_area: "imports_migration",
  workflow_name: "workflows/chunk.requested",
  subject_type: "import_sweep",
  subject_id: "daily:2027-03-01T00:00Z",
  idempotency_key: "workflow-chunk/import_sweep/daily:2027-03-01T00:00Z/1/1",
  schema_version: 1,
  status: "pending",
  dispatch_attempts: 0,
  next_attempt_at: NOW,
  last_error_code: null,
  last_error_message: null,
  event_ids: [],
  context: { planRevision: 1, chunk: 1 },
  dispatched_at: null,
  dead_letter_at: null,
  created_at: NOW,
  updated_at: NOW,
});

const failing = (code = "XX000") =>
  Response.json(
    { code, message: CELL_VALUE, details: null, hint: null },
    { status: 500 },
  );

function ledger(tenants: readonly string[]) {
  const rows = tenants.map(ledgerRow);
  const limits: number[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (pathname.endsWith("/rpc/request_import_sweeps")) {
      const { p_limit: limit } = await parsePostgrestJsonBody(
        init,
        z.object({ p_limit: z.number() }),
      );

      limits.push(limit);

      return Response.json(rows);
    }

    const { p_request_id: id, p_dispatched: dispatched } =
      await parsePostgrestJsonBody(
        init,
        z.object({ p_request_id: z.string(), p_dispatched: z.boolean() }),
      );

    const row = rows.find((candidate) => candidate.id === id);

    if (
      row === undefined ||
      !pathname.endsWith("/rpc/record_workflow_dispatch_outcome")
    ) {
      throw new Error("Unexpected request");
    }

    return Response.json({
      outcome: "recorded",
      tenant_id: row.tenant_id,
      request: { ...row, status: dispatched ? "dispatched" : "failed" },
    });
  });

  return { client, rows, limits };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2555 the scan asks for the sweeps", () => {
  it("sends one event for each ministry, and one that fails holds back no other", async () => {
    const tenants = Array.from({ length: 12 }, () => randomUUID());
    const { client } = ledger(tenants);
    const [, refused] = tenants;

    const dispatcher = vi.fn<Dispatcher>(async ({ envelope }) => {
      await Promise.resolve();

      if (envelope.tenantId === refused) {
        throw new Error("no_answer");
      }

      return { dispatched: true, eventIds: [randomUUID()], error: null };
    });

    await expect(requestImportSweeps({ client, dispatcher })).resolves.toEqual({
      requested: 12,
      failed: 1,
    });
    expect(
      dispatcher.mock.calls.map(([{ envelope }]) => envelope.tenantId).sort(),
    ).toEqual([...tenants].sort());
  });

  it("counts an event that was not sent, and one whose sending can't be recorded", async () => {
    const tenants = Array.from({ length: 3 }, () => randomUUID());
    const { client, rows, limits } = ledger(tenants);
    const [refused, unrecorded] = tenants;

    const dispatcher = vi.fn<Dispatcher>(async ({ envelope }) => {
      if (envelope.tenantId === unrecorded) {
        rows.splice(
          rows.findIndex(({ tenant_id: tenant }) => tenant === unrecorded),
          1,
        );
      }

      return await Promise.resolve(
        envelope.tenantId === refused
          ? { dispatched: false, eventIds: [], error: "no_answer" }
          : { dispatched: true, eventIds: [randomUUID()], error: null },
      );
    });

    await expect(requestImportSweeps({ client, dispatcher })).resolves.toEqual({
      requested: 3,
      failed: 2,
    });
    expect(limits).toEqual([100]);
  });

  it("puts identifiers only into the event", async () => {
    const tenantId = randomUUID();
    const { client, rows } = ledger([tenantId]);

    const dispatcher = vi.fn<Dispatcher>(
      async () =>
        await Promise.resolve({
          dispatched: true,
          eventIds: [],
          error: null,
        }),
    );

    await requestImportSweeps({ client, dispatcher });

    expect(dispatcher.mock.calls[0]?.[0].envelope).toEqual({
      tenantId,
      workflowName: "workflows/chunk.requested",
      schemaVersion: 1,
      subject: { type: "import_sweep", id: "daily:2027-03-01T00:00Z" },
      dispatchRequestId: rows[0]?.id,
      context: { planRevision: 1, chunk: 1 },
    });
  });

  const counts = {
    scanned: 0,
    dispatched: 0,
    failed: 0,
    abandoned: 0,
    skipped: 0,
  };

  const recovered = {
    retried: 0,
    scanned: 0,
    dispatched: 0,
    failed: 0,
    deadLettered: 0,
    skippedClaimed: 0,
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

  it.each([
    [
      "nothing",
      async () => await Promise.resolve({ requested: 2, failed: 0 }),
      0,
    ],
    [
      "a code when an event was not sent",
      async () => await Promise.resolve({ requested: 2, failed: 1 }),
      1,
    ],
    [
      "a code when the request fails",
      async () => await Promise.reject(databaseError()),
      1,
    ],
  ])(
    "reports %s, and the other work of the scan is done",
    async (_name, requestSweeps, reported) => {
      const reportSweepFailure = vi.fn<() => void>();
      const scan = vi.fn(async () => await Promise.resolve(recovered));
      const recoverChunks = vi.fn(async () => await Promise.resolve(counts));
      const sweep = vi.fn(async () => await Promise.resolve(refunds));

      const { result } = await new InngestTestEngine({
        function: createDispatchRecoveryScan({
          recoverIdentity: async () => undefined,
          trimCredentials: async () => 0,
          requireClient: () => ledger([]).client,
          scan,
          recoverChunks,
          sweep,
          requestSweeps,
          reportSweepFailure,
          recoverMail: async () => await Promise.resolve(receivedMail),
        }),
      }).execute();

      expect(result).toEqual({
        ...recovered,
        chunks: counts,
        refunds,
        receivedMail,
      });
      expect(scan).toHaveBeenCalledOnce();
      expect(recoverChunks).toHaveBeenCalledOnce();
      expect(sweep).toHaveBeenCalledOnce();
      expect(reportSweepFailure).toHaveBeenCalledTimes(reported);
    },
  );

  it("tells Asym with a code when a request fails, always in the same group", () => {
    const errors = vi.spyOn(console, "error").mockReturnValue();
    const capture = vi.fn<typeof captureError>();
    reportSweepRequestFailure(capture);
    reportSweepRequestFailure(capture);

    expect(errors).toHaveBeenCalledWith(
      "[imports-migration] sweep_request_failed",
    );
    expect(capture).toHaveBeenCalledTimes(2);

    for (const [error, context, tags, group] of capture.mock.calls) {
      expect(error.message).toBe("sweep_request_failed");
      expect([context, tags]).toEqual([undefined, undefined]);
      expect(group).toEqual(["imports-migration", "sweep_request_failed"]);
    }
  });

  it("goes on when the error tracker can't be reached", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => {
      reportSweepRequestFailure(() => {
        throw new Error(CELL_VALUE);
      });
    }).not.toThrow();
  });
});

function chunkOf(
  answer: (name: string, args: Record<string, Json>) => Json | Response,
  tenantId: string,
) {
  const calls: { name: string; args: Record<string, Json> }[] = [];
  const telemetry = recordedTelemetry();
  const renew = vi.fn(async () => await Promise.resolve(NOW));

  const client = createFakeSupabaseClient(async (input, init) => {
    const name = postgrestRequestUrl(input).pathname.split("/").at(-1) ?? "";

    const args = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    calls.push({ name, args });
    const given = answer(name, args);

    return given instanceof Response ? given : Response.json(given);
  });

  const work = {
    tenantId,
    planRevision: 1,
    chunk: 1,
    dispatchRequestId: randomUUID(),
    chunkSize: 50,
    leaseSeconds: 300,
    client,
    offset: 0,
    fencingToken: 7,
    renew,
  };

  return { calls, telemetry, renew, work };
}

describe("#2555 the sweep job", () => {
  const tenantId = randomUUID();

  const artifact = () => ({ source: "imports", artifact_id: randomUUID() });

  const page = (artifacts: Json[], lastPage = true) => ({
    outcome: "reported",
    tenant_id: tenantId,
    seen: 5,
    due: 3,
    kept: 1,
    delete: artifacts,
    last_page: lastPage,
  });

  const finished = {
    outcome: "finished",
    tenant_id: tenantId,
    seen: 5,
    due: 3,
    kept: 1,
    deleted: 2,
    failed: 1,
  };

  function sweeping(
    answer: Parameters<typeof chunkOf>[0],
    storage?: RetentionStorage,
  ) {
    const { work, ...chunk } = chunkOf(answer, tenantId);

    const run = async () =>
      await createRetentionSweepJob(chunk.telemetry.ports, {
        storedFiles: storage,
      }).processChunk({
        ...work,
        subject: { type: "import_sweep", id: "daily:2027-03-01T00:00Z" },
      });

    return { ...chunk, run };
  }

  it("goes on with the next artifact when one fails, and says so with a code", async () => {
    const [bad, good] = [artifact(), artifact()];

    const { calls, telemetry, run } = sweeping((name, args) => {
      if (name === "report_import_sweep_page") {
        return page([bad, good]);
      }

      if (name === "finish_import_sweep") {
        return finished;
      }

      return JSON.stringify(args).includes(bad.artifact_id)
        ? failing()
        : { outcome: "deleted", tenant_id: tenantId };
    });

    await expect(run()).resolves.toEqual({
      result: { seen: 5, due: 3, kept: 1 },
      hasNext: false,
    });
    expect(calls.map(({ name }) => name)).toEqual([
      "report_import_sweep_page",
      "delete_import_sweep_artifact",
      "delete_import_sweep_artifact",
      "finish_import_sweep",
    ]);
    expect(telemetry.ports.captureError).toHaveBeenCalledOnce();
    expect(telemetry.written()).not.toContain(CELL_VALUE);
  });

  it("asks for pieces of a thousand rows until nothing is left, and keeps its lease", async () => {
    const answers = ["more", "more", "deleted"];

    const { calls, renew, run } = sweeping((name) => {
      if (name === "report_import_sweep_page") {
        return page([artifact()], false);
      }

      return { outcome: answers.shift() ?? "", tenant_id: tenantId };
    });

    await expect(run()).resolves.toMatchObject({ hasNext: true });

    const pieces = calls.filter(
      ({ name }) => name === "delete_import_sweep_artifact",
    );

    expect(pieces).toHaveLength(3);
    expect(pieces.map(({ args }) => args.p_piece)).toEqual([1000, 1000, 1000]);
    expect(pieces.map(({ args }) => args.p_fencing_token)).toEqual([7, 7, 7]);
    expect(renew).toHaveBeenCalledTimes(3);
  });

  it("stops without another deletion once its lease is lost", async () => {
    const { calls, run, renew } = sweeping((name) =>
      name === "report_import_sweep_page"
        ? page([artifact(), artifact()])
        : Response.json(
            {
              code: "55000",
              message: "workflow_chunk_lease_lost",
              details: null,
              hint: null,
            },
            { status: 400 },
          ),
    );

    renew.mockRejectedValue(new Error("lease_lost"));
    await expect(run()).rejects.toThrow("lease_lost");
    expect(calls).toHaveLength(2);
  });

  it("refuses an answer that names another ministry", async () => {
    const { calls, run } = sweeping(() => ({
      ...page([artifact()]),
      tenant_id: randomUUID(),
    }));

    await expect(run()).rejects.toThrow("unexpected_failure");
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["report_import_sweep_page", "not_found"],
    ["finish_import_sweep", "not_found"],
    ["finish_import_sweep", "authority_lost"],
  ])("doesn't ask again when %s answers %s", async (refusedCall, outcome) => {
    const { run, telemetry } = sweeping((name) =>
      name === refusedCall ? { outcome } : page([]),
    );

    await expect(run()).rejects.toMatchObject({ name: "NonRetriableError" });
    expect(telemetry.ports.captureError).toHaveBeenCalledOnce();
  });

  const BROKEN_CALLS = [
    "report_import_sweep_page",
    "delete_import_sweep_artifact",
    "finish_import_sweep",
  ];

  const BROKEN_ANSWERS: readonly (readonly [string, () => Json | Response])[] =
    [
      ["the code 22P02", () => failing("22P02")],
      ["the code 23503", () => failing("23503")],
      ["the code 23505", () => failing("23505")],
      ["the code 42501", () => failing("42501")],
      ["an answer of another shape", () => ({ outcome: "reported" })],
    ];

  it.each(
    BROKEN_CALLS.flatMap((call) =>
      BROKEN_ANSWERS.map(([name, answer]) => [call, name, answer] as const),
    ),
  )("tells Asym when %s gives %s", async (call, _name, answer) => {
    const { run, telemetry } = sweeping((name) => {
      if (name === call) {
        return answer();
      }

      if (name === "delete_import_sweep_artifact") {
        return { outcome: "deleted", tenant_id: tenantId };
      }

      return name === "finish_import_sweep" ? finished : page([artifact()]);
    });

    await run().catch(() => null);

    expect(telemetry.ports.captureError).toHaveBeenCalledOnce();

    const [report] = telemetry.ports.captureError.mock.calls;

    expect(report?.[0].message).toBe("unexpected_failure");
    expect(report?.[3]).toEqual([
      "imports-migration",
      "job_step_failed",
      "import_sweep",
      tenantId,
    ]);
    expect(telemetry.written()).not.toContain(CELL_VALUE);
  });

  it("doesn't call a lease that another worker took a fault", async () => {
    const { run, renew, telemetry } = sweeping(() =>
      Response.json(
        {
          code: "55000",
          message: "workflow_chunk_lease_lost",
          details: null,
          hint: null,
        },
        { status: 400 },
      ),
    );

    renew.mockRejectedValue(new Error("lease_lost"));
    await expect(run()).rejects.toThrow("lease_lost");
    expect(telemetry.ports.captureError).not.toHaveBeenCalled();
  });

  it("does nothing more when the run has ended", async () => {
    const { calls, run } = sweeping(() => ({
      outcome: "ended",
      tenant_id: tenantId,
    }));

    await expect(run()).resolves.toEqual({ result: {}, hasNext: false });
    expect(calls).toHaveLength(1);
  });

  it("ends only after the pages of files too, and asks for no page twice in one chunk", async () => {
    const answers = [
      { outcome: "planned", tenant_id: tenantId, work: [], last_page: false },
      { outcome: "planned", tenant_id: tenantId, work: [], last_page: true },
    ];

    const { calls, run } = sweeping((name) => {
      if (name === "plan_import_storage_holds") {
        return answers.shift() ?? {};
      }

      return name === "finish_import_sweep" ? finished : page([]);
    }, storageDouble().storage);

    await expect(run()).resolves.toMatchObject({ hasNext: true });
    await expect(run()).resolves.toMatchObject({ hasNext: false });
    expect(calls.map(({ name }) => name).sort()).toEqual([
      "finish_import_sweep",
      "plan_import_storage_holds",
      "plan_import_storage_holds",
      "report_import_sweep_page",
      "report_import_sweep_page",
    ]);
  });
});

describe("#2555 the job of a Legal hold", () => {
  const tenantId = randomUUID();

  const item = (action: "apply" | "remove") => ({
    id: randomUUID(),
    file_id: randomUUID(),
    action,
  });

  const fileOf = ({ file_id: fileId }: ReturnType<typeof item>) => ({
    tenantId,
    fileId,
  });

  const holding = (
    answer: Parameters<typeof chunkOf>[0],
    storage?: RetentionStorage,
  ) => {
    const { work, ...chunk } = chunkOf(answer, tenantId);

    const run = async () =>
      await createLegalHoldJob(chunk.telemetry.ports, {
        storedFiles: storage,
      }).processChunk({
        ...work,
        subject: { type: "import_legal_hold", id: randomUUID() },
      });

    return { ...chunk, run };
  };

  const planned = (work: Json[], lastPage = true) => ({
    outcome: "planned",
    tenant_id: tenantId,
    work,
    last_page: lastPage,
  });

  const recorded = { outcome: "recorded", tenant_id: tenantId };

  it("asks the database nothing while no storage is connected", async () => {
    const { calls, run } = holding(() => ({}));

    await expect(run()).resolves.toEqual({ result: {}, hasNext: false });
    expect(calls).toEqual([]);
  });

  it("records only what storage has confirmed, and goes on after a failure", async () => {
    const [lost, kept] = [item("apply"), item("apply")];
    const double = storageDouble(fileOf(lost), fileOf(kept));
    const { isHeld } = double.storage;

    const { calls, renew, run } = holding(
      (name) =>
        name === "plan_import_storage_holds"
          ? planned([lost, kept], false)
          : recorded,
      {
        ...double.storage,
        isHeld: async (file, holdId) =>
          file.fileId !== lost.file_id && (await isHeld(file, holdId)),
      },
    );

    await expect(run()).resolves.toEqual({ result: {}, hasNext: true });
    expect(
      calls
        .filter(({ name }) => name === "record_import_storage_hold")
        .map(({ args }) => [args.p_storage_hold_id, args.p_step]),
    ).toEqual([[kept.id, "applied"]]);
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it("takes a hold off again when the database says that it was released meanwhile", async () => {
    const work = item("apply");
    const double = storageDouble(fileOf(work));

    const { calls, run } = holding((name, args) => {
      if (name === "plan_import_storage_holds") {
        return planned([work]);
      }

      return args.p_step === "applied"
        ? { outcome: "released", tenant_id: tenantId }
        : recorded;
    }, double.storage);

    await run();

    expect(double.held(fileOf(work))).toBe(false);
    expect(calls.map(({ args }) => args.p_step)).toEqual([
      undefined,
      "applied",
      "removed",
    ]);
  });

  it("goes on with the next file when a step can't be recorded, and says so with a code", async () => {
    const [bad, good] = [item("apply"), item("remove")];

    const { calls, telemetry, run } = holding(
      (name, args) => {
        if (name === "plan_import_storage_holds") {
          return planned([bad, good]);
        }

        return args.p_storage_hold_id === bad.id ? failing() : recorded;
      },
      storageDouble(fileOf(bad), fileOf(good)).storage,
    );

    await expect(run()).resolves.toMatchObject({ hasNext: false });
    expect(calls).toHaveLength(3);
    expect(telemetry.ports.captureError).toHaveBeenCalledOnce();
    expect(telemetry.written()).not.toContain(CELL_VALUE);
  });

  it.each([
    [
      "the plan can't be read",
      "plan_import_storage_holds",
      () => failing("22P02"),
    ],
    [
      "the plan is refused",
      "plan_import_storage_holds",
      () => ({ outcome: "not_found" }),
    ],
    [
      "a step can't be recorded",
      "record_import_storage_hold",
      () => failing("22023"),
    ],
  ])(
    "tells Asym when %s, in a group of its own",
    async (_name, call, answer) => {
      const work = item("apply");

      const { telemetry, run } = holding(
        (name) => (name === call ? answer() : planned([work])),
        storageDouble(fileOf(work)).storage,
      );

      await run().catch(() => null);

      expect(telemetry.ports.captureError).toHaveBeenCalledOnce();
      expect(telemetry.ports.captureError.mock.calls[0]?.[3]).toEqual([
        "imports-migration",
        "job_step_failed",
        "import_legal_hold",
        tenantId,
      ]);
      expect(telemetry.written()).not.toContain(CELL_VALUE);
    },
  );

  it("refuses a plan that names another ministry, before storage is asked", async () => {
    const work = item("apply");
    const { storage } = storageDouble(fileOf(work));

    const { run } = holding(
      () => ({ ...planned([work]), tenant_id: randomUUID() }),
      storage,
    );

    await expect(run()).rejects.toThrow("unexpected_failure");
    expect(storage.applyHold).not.toHaveBeenCalled();
  });

  it("stops once its lease is lost", async () => {
    const work = [item("apply"), item("apply")];
    const { storage } = storageDouble();

    const { renew, run } = holding(
      (name) =>
        name === "plan_import_storage_holds" ? planned(work) : recorded,
      storage,
    );

    renew.mockRejectedValue(new Error("lease_lost"));
    await expect(run()).rejects.toThrow("lease_lost");
    expect(storage.applyHold).toHaveBeenCalledOnce();
  });
});
