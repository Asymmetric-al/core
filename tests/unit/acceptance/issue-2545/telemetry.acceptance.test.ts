import type { createAuditLogger } from "@asym/lib/audit/logger";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createTelemetry,
  identifier,
  jobPayload,
  readJob,
  safeAudit,
  sendJob,
} from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { SafeFacts } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { workflowEventEnvelopeSchema } from "../../../../packages/api/src/workflows/events";
import { tenantId } from "../../../../packages/api/tests/unit/offline-supabase";
import {
  CELL_VALUE,
  CONTENT,
  databaseError,
  FILE_NAME,
  HEADER,
  IMPORT_ID,
  IMPORT_NAME,
  recordedTelemetry,
} from "./harness";

const importId = identifier(IMPORT_ID);
const startedAt = new Date("2026-12-23T09:00:00.000Z");

const job = {
  workflowName: "imports-migration/import.requested",
  tenantId: identifier(tenantId),
  subject: { type: "import", id: importId },
  facts: { stage: "importing", rowCount: 1204 },
} as const;

const signal = {
  monitorId: "M-Q19-3",
  owner: "engineering_on_call",
  threshold: { comparison: "above", limit: 0, observed: 2 },
  facts: { importId, stage: "importing" },
} as const;

const claimedFacts = z.custom<SafeFacts>();

const unsafeFacts = [
  ["a file name as an identifier", claimedFacts.parse({ importId: FILE_NAME })],
  ["an import name as a stage", claimedFacts.parse({ stage: IMPORT_NAME })],
  ["a cell value as a count", claimedFacts.parse({ rowCount: CELL_VALUE })],
  ["a cell value as a date", claimedFacts.parse({ startedAt: CELL_VALUE })],
  ["a cell value as a safe code", claimedFacts.parse({ outcome: CELL_VALUE })],
  ["a header as a key", claimedFacts.parse({ [HEADER]: 3 })],
  [
    "a file name under its own key",
    claimedFacts.parse({ fileName: FILE_NAME }),
  ],
  ["a share outside zero to one", claimedFacts.parse({ share: 12 })],
  ["a negative count", claimedFacts.parse({ rowCount: -1 })],
  ["an invalid date", claimedFacts.parse({ startedAt: new Date(CELL_VALUE) })],
  [
    "a nested object",
    claimedFacts.parse({ importId: { fileName: FILE_NAME } }),
  ],
] as const;

type Telemetry = ReturnType<typeof createTelemetry>;

const claimedAudit =
  z.custom<Parameters<ReturnType<typeof safeAudit>["record"]>[0]>();

const claimedJob = z.custom<Parameters<typeof jobPayload>[0]>();
const claimedSignal = z.custom<Parameters<Telemetry["raiseSignal"]>[0]>();
const claimedMeasure = z.custom<Parameters<Telemetry["recordMeasure"]>[0]>();

function thrownBy(run: () => void): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }

  throw new Error("Expected a refusal");
}

function expectNoContent(text: string) {
  for (const value of CONTENT) {
    expect(text).not.toContain(value);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2545 identifier-only helper", () => {
  it("emits identifiers, counts, stages, dates, shares and safe codes", () => {
    const recorded = recordedTelemetry();
    const telemetry = createTelemetry(recorded.ports);

    telemetry.log("stage_changed", {
      importId,
      stage: "importing",
      rowCount: 1204,
      startedAt,
      share: 0.25,
      outcome: "import_not_found",
    });

    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] stage_changed",
        {
          importId: IMPORT_ID,
          stage: "importing",
          rowCount: 1204,
          startedAt: "2026-12-23T09:00:00.000Z",
          share: 0.25,
          outcome: "import_not_found",
        },
      ],
    ]);
  });

  it("refuses an empty identifier", () => {
    expect(() => identifier("")).toThrow("identifier-only");
  });

  it.each(CONTENT)(
    "refuses %j as an identifier without repeating it",
    (value) => {
      const error = thrownBy(() => {
        identifier(value);
      });

      expect(error.cause).toBeUndefined();
      expect(`${error.message}${error.stack}`).not.toContain(value);
    },
  );

  it.each(unsafeFacts)(
    "refuses %s in every output before anything is emitted",
    async (_name, facts) => {
      const recorded = recordedTelemetry();
      const telemetry = createTelemetry(recorded.ports);
      const logExport = vi.fn(async () => undefined);

      const refusals = [
        () => {
          telemetry.log("stage_changed", facts);
        },
        () => {
          telemetry.trace("job_step", facts);
        },
        () => {
          telemetry.reportFailure("operation_failed", {
            error: databaseError(),
            facts,
          });
        },
        () => {
          telemetry.raiseSignal({ ...signal, facts });
        },
        () => {
          telemetry.recordMeasure({ measureId: "M-Q12-4", facts });
        },
        () => {
          jobPayload({ ...job, facts });
        },
      ];

      for (const refuse of refusals) {
        expectNoContent(thrownBy(refuse).message);
      }

      await expect(
        safeAudit({ logExport }).record({
          action: "crm_export_created",
          resource: "import",
          resourceId: importId,
          facts,
        }),
      ).rejects.toThrow("identifier-only");

      expect(logExport).not.toHaveBeenCalled();
      expect(recorded.emitted).toEqual([]);
    },
  );

  it("reports a failure as its error class and safe code only", () => {
    const recorded = recordedTelemetry();

    createTelemetry(recorded.ports).reportFailure("job_step_failed", {
      error: databaseError(),
      facts: { importId },
    });

    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] job_step_failed",
        {
          importId: IMPORT_ID,
          errorClass: "PostgrestError",
          outcome: "changed_elsewhere",
        },
      ],
    ]);
    expectNoContent(recorded.written());
  });

  it("names the class of a database error the client returns as plain data", () => {
    const recorded = recordedTelemetry();

    createTelemetry(recorded.ports).reportFailure("operation_failed", {
      error: {
        message: CELL_VALUE,
        code: "23505",
        details: null,
        hint: IMPORT_NAME,
      },
      facts: {},
    });

    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] operation_failed",
        { errorClass: "PostgrestError", outcome: "changed_elsewhere" },
      ],
    ]);
    expectNoContent(recorded.written());
  });

  it.each([
    Object.assign(new Error("x"), { name: FILE_NAME }),
    CELL_VALUE,
    { message: CELL_VALUE, name: HEADER },
    null,
  ])("does not trust the name a thrown value gives itself (%#)", (thrown) => {
    const recorded = recordedTelemetry();

    createTelemetry(recorded.ports).reportFailure("operation_failed", {
      error: thrown,
      facts: {},
    });

    expectNoContent(recorded.written());
    expect(recorded.written()).toContain("Unknown");
  });

  it("keeps reporting when the error tracker fails", () => {
    const recorded = recordedTelemetry();
    recorded.ports.captureError.mockImplementation(() => {
      throw new Error(CELL_VALUE);
    });

    createTelemetry(recorded.ports).reportFailure("operation_failed", {
      error: new Error(CELL_VALUE),
      facts: {},
    });

    expect(recorded.lines()).toHaveLength(2);
    expectNoContent(recorded.written());
  });

  it("traces with safe attributes and gives back only an end", () => {
    const recorded = recordedTelemetry();

    const trace = createTelemetry(recorded.ports).trace("job_step", {
      importId,
    });

    trace.end();

    expect(recorded.emitted).toEqual([
      ["imports-migration.job_step", "imports-migration"],
      { importId: IMPORT_ID },
    ]);
    expect(Object.keys(trace)).toEqual(["end"]);
    expect(recorded.end).toHaveBeenCalledOnce();
  });

  it("writes an audit entry through the existing logger", async () => {
    const logExport =
      vi.fn<ReturnType<typeof createAuditLogger>["logExport"]>();

    await safeAudit({ logExport }).record({
      action: "crm_export_created",
      resource: "import",
      resourceId: importId,
      facts: { rowCount: 3 },
    });

    expect(logExport.mock.calls).toEqual([
      ["crm_export_created", "import", IMPORT_ID, { rowCount: 3 }],
    ]);
  });

  it("refuses an audit action that is not a Phase 30 act", async () => {
    const logExport =
      vi.fn<ReturnType<typeof createAuditLogger>["logExport"]>();

    await expect(
      safeAudit({ logExport }).record(
        claimedAudit.parse({
          action: "support_report_exported",
          resource: "import",
          resourceId: importId,
          facts: {},
        }),
      ),
    ).rejects.toThrow("identifier-only");
    expect(logExport).not.toHaveBeenCalled();
  });

  it("builds a job payload the workflow envelope accepts", () => {
    const payload = jobPayload(job);

    expect(workflowEventEnvelopeSchema.parse(payload)).toEqual(payload);
    expect(payload).toEqual({
      tenantId,
      workflowName: "imports-migration/import.requested",
      schemaVersion: 1,
      subject: { type: "import", id: IMPORT_ID },
      context: { stage: "importing", rowCount: 1204 },
    });
  });

  it.each([
    ["a content-like key", { ...job, fileName: FILE_NAME }],
    ["a content-like workflow name", { ...job, workflowName: IMPORT_NAME }],
    [
      "a content-like subject",
      { ...job, subject: { type: "import", id: FILE_NAME } },
    ],
    [
      "a content-like subject type",
      { ...job, subject: { type: HEADER, id: importId } },
    ],
  ])("refuses a job payload with %s", (_name, payload) => {
    expect(() => jobPayload(claimedJob.parse(payload))).toThrow(
      "identifier-only",
    );
  });

  it("raises a signal with its monitor, owner and crossed threshold", () => {
    const recorded = recordedTelemetry();

    expect(createTelemetry(recorded.ports).raiseSignal(signal)).toBe(true);
    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] signal_raised",
        {
          importId: IMPORT_ID,
          stage: "importing",
          monitorId: "M-Q19-3",
          owner: "engineering_on_call",
          comparison: "above",
          limit: 0,
          observed: 2,
        },
      ],
    ]);
    expect(recorded.ports.captureMessage).toHaveBeenCalledWith(
      "M-Q19-3 for engineering_on_call",
      "warning",
      {
        importId: IMPORT_ID,
        stage: "importing",
        monitorId: "M-Q19-3",
        owner: "engineering_on_call",
        comparison: "above",
        limit: 0,
        observed: 2,
      },
    );
  });

  it.each([
    { comparison: "above", limit: 2, observed: 2 },
    { comparison: "below", limit: 0.6, observed: 0.6 },
  ] as const)("raises nothing at the threshold (%#)", (threshold) => {
    const recorded = recordedTelemetry();

    expect(
      createTelemetry(recorded.ports).raiseSignal({ ...signal, threshold }),
    ).toBe(false);
    expect(recorded.emitted).toEqual([]);
  });

  it.each([
    ["no monitor ID", { ...signal, monitorId: undefined }],
    ["no owner", { ...signal, owner: undefined }],
    ["no threshold", { ...signal, threshold: undefined }],
    ["a free-text owner", { ...signal, owner: CELL_VALUE }],
    ["a free-text monitor", { ...signal, monitorId: FILE_NAME }],
    ["a learning measure", { ...signal, monitorId: "M-Q12-4" }],
    ["another learning measure", { ...signal, monitorId: "M-Q11-1" }],
    ["a padded learning measure", { ...signal, monitorId: "M-Q12-04" }],
    ["a padded question", { ...signal, monitorId: "M-Q012-4" }],
    ["a doubled dash", { ...signal, monitorId: "M-Q12--4" }],
  ])("refuses a raised signal with %s", (_name, broken) => {
    const recorded = recordedTelemetry();
    const telemetry = createTelemetry(recorded.ports);

    expect(() => telemetry.raiseSignal(claimedSignal.parse(broken))).toThrow(
      "identifier-only",
    );
    expect(recorded.emitted).toEqual([]);
  });

  it.each([
    "M-Q9-7",
    "M-Q10-4",
    "M-Q10-5",
    "M-Q11-1",
    "M-Q11-2",
    "M-Q12-4",
    "M-Q12-5",
    "M-Q13-7",
    "M-Q14-8",
  ] as const)("records the ratified learning signal %s", (measureId) => {
    const recorded = recordedTelemetry();

    createTelemetry(recorded.ports).recordMeasure({ measureId, facts: {} });

    expect(recorded.lines()).toEqual([
      ["[imports-migration] measure_recorded", { measureId }],
    ]);
  });

  it("records a learning measure and never raises it", () => {
    const recorded = recordedTelemetry();
    const telemetry = createTelemetry(recorded.ports);

    telemetry.recordMeasure({ measureId: "M-Q12-5", facts: { rowCount: 40 } });

    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] measure_recorded",
        { rowCount: 40, measureId: "M-Q12-5" },
      ],
    ]);
    expect(recorded.ports.captureMessage).not.toHaveBeenCalled();
    expect(() =>
      telemetry.recordMeasure(
        claimedMeasure.parse({
          measureId: "M-Q12-5",
          owner: "engineering_on_call",
          facts: {},
        }),
      ),
    ).toThrow("identifier-only");
  });
});

describe("sending and reading a job event", () => {
  const chunkJob = {
    workflowName: "workflows/chunk.requested",
    tenantId: identifier("00000000-0000-0000-0000-000000000001"),
    subject: { type: "import", id: importId },
    dispatchRequestId: identifier("3c5a7d10-5f0b-4b1e-9f55-0b6a3f0a7c11"),
    facts: { planRevision: 2, chunk: 1, actorId: identifier(tenantId) },
  } as const;

  const sent = () =>
    vi.fn(async (input: { envelope: unknown }) => {
      await Promise.resolve(input);

      return { dispatched: true, eventIds: ["1"], error: null };
    });

  it("sends the stored request once, for the seeded organization too", async () => {
    const dispatch = sent();

    await expect(sendJob(chunkJob, dispatch)).resolves.toBe(true);
    expect(dispatch.mock.calls).toEqual([
      [
        {
          name: chunkJob.workflowName,
          dedupeId: `${chunkJob.workflowName}:${chunkJob.dispatchRequestId}`,
          envelope: jobPayload(chunkJob),
        },
      ],
    ]);
  });

  it("reads back what it sent, and nothing that holds content", () => {
    const event = z.json().parse(jobPayload(chunkJob));

    expect(readJob(event)).toEqual(chunkJob);
    expect(readJob(z.json().parse(jobPayload(job)))).toEqual({
      ...job,
      dispatchRequestId: undefined,
    });
    expect(
      readJob({ ...jobPayload(chunkJob), fileName: FILE_NAME }),
    ).toBeUndefined();
    expect(
      readJob({ ...jobPayload(chunkJob), context: { rowCount: CELL_VALUE } }),
    ).toBeUndefined();
    expect(readJob(FILE_NAME)).toBeUndefined();
  });

  it("says that a job was not sent without repeating why", async () => {
    const telemetry = recordedTelemetry();

    await expect(
      sendJob(
        chunkJob,
        async () =>
          await Promise.resolve({
            dispatched: false,
            eventIds: [],
            error: `refused ${CELL_VALUE}`,
          }),
      ),
    ).resolves.toBe(false);
    expect(telemetry.lines()).toEqual([
      [
        "[imports-migration] job_not_sent",
        {
          tenantId: chunkJob.tenantId,
          requestId: chunkJob.dispatchRequestId,
        },
      ],
    ]);
  });
});
