import type {
  createAuditLogger,
  ExportAuditAction,
} from "@asym/lib/audit/logger";
import {
  captureError,
  captureMessage,
  captureWithoutRequest,
  startTransaction,
} from "@asym/lib/monitoring/sentry";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import { ApiHttpError, toApiHttpError } from "../../shared/http-errors";
import { isText } from "../../shared/json-coerce";
import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { parseWorkflowEnvelopeOrThrow } from "../../workflows/envelope-guard";
import {
  WORKFLOW_CHUNK_EVENT,
  workflowEventEnvelopeSchema,
} from "../../workflows/events";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchEventId,
  workflowDispatchRequestRowSchema,
} from "../../workflows/ledger";
import type { RequestWorkflowDispatchDeps } from "../../workflows/ledger";
import { FRESH_PROOF_REQUIRED, outcomeCode, OUTCOMES } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";

const IMPORT_STAGES = [
  "draft",
  "checking_file",
  "ready_to_review",
  "waiting_to_start",
  "importing",
  "stopping",
  "done",
  "needs_attention",
  "stopped",
  "failed",
  "discarded",
] as const;

const SWITCH_STAGES = [
  "preparing",
  "scheduled",
  "committing",
  "switch_live",
  "switch_closed",
  "decommissioned",
] as const;

const LEARNING_MEASURES = [
  "M-Q9-7",
  "M-Q10-4",
  "M-Q10-5",
  "M-Q11-1",
  "M-Q11-2",
  "M-Q12-4",
  "M-Q12-5",
  "M-Q13-7",
  "M-Q14-8",
] as const;

const MONITOR_ID = /^M-Q[1-9]\d*-[1-9]\d*$/;

const SIGNAL_OWNERS = [
  "engineering_on_call",
  "founder",
  "phase_9_owner",
  "phase_12_owner",
  "phase_30_product_owner",
  "phase_34_owner",
] as const;

const ERROR_CLASSES = new Set([
  "AbortError",
  "AggregateError",
  "ApiHttpError",
  "ApiResponseContractError",
  "Error",
  "NonRetriableError",
  "PostgrestError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
  "ZodError",
]);

const identifierSchema = z.guid().brand<"ImportsIdentifier">();
const count = z.int().nonnegative();
const stage = z.enum([...IMPORT_STAGES, ...SWITCH_STAGES]);

const factsSchema = z
  .strictObject({
    tenantId: identifierSchema,
    actorId: identifierSchema,
    importId: identifierSchema,
    planId: identifierSchema,
    reversalId: identifierSchema,
    switchId: identifierSchema,
    jobId: identifierSchema,
    requestId: identifierSchema,
    rowCount: count,
    changedCount: count,
    heldCount: count,
    attemptCount: count,
    planRevision: count,
    chunk: count,
    share: z.number().min(0).max(1),
    stage,
    previousStage: stage,
    startedAt: z.date(),
    finishedAt: z.date(),
    outcome: outcomeCode,
  })
  .partial();

export type Identifier = z.output<typeof identifierSchema>;

export type SafeFacts = z.output<typeof factsSchema>;

type LearningMeasure = (typeof LEARNING_MEASURES)[number];

type MonitorId = `M-Q${number}-${number}`;

const monitorId = z.custom<MonitorId>(
  (id) =>
    isText(id) &&
    MONITOR_ID.test(id) &&
    LEARNING_MEASURES.every((measure) => measure !== id),
);

const signalSchema = z.strictObject({
  monitorId,
  owner: z.enum(SIGNAL_OWNERS),
  threshold: z.strictObject({
    comparison: z.enum(["above", "below"]),
    limit: z.number(),
    observed: z.number(),
  }),
  facts: factsSchema,
});

const measureSchema = z.strictObject({
  measureId: z.enum(LEARNING_MEASURES),
  facts: factsSchema,
});

type RaisedSignal<Id extends MonitorId> = Omit<
  z.output<typeof signalSchema>,
  "monitorId"
> & { monitorId: Id extends LearningMeasure ? never : Id };

const jobSchema = z.strictObject({
  workflowName: z.enum([
    "imports-migration/import.requested",
    WORKFLOW_CHUNK_EVENT,
  ]),
  tenantId: identifierSchema,
  subject: z.strictObject({
    type: z.enum([
      "import",
      "import_file",
      "import_legal_hold",
      "import_plan",
      "import_reversal",
      "import_review",
      "switch",
    ]),
    id: identifierSchema,
  }),
  dispatchRequestId: identifierSchema.optional(),
  facts: factsSchema,
});

const storedDate = z.iso.datetime().transform((text) => new Date(text));

const jobEventSchema = workflowEventEnvelopeSchema
  .extend({
    context: z.preprocess(
      (context) => context ?? {},
      factsSchema.extend({
        startedAt: storedDate.optional(),
        finishedAt: storedDate.optional(),
      }),
    ),
  })
  .transform(({ schemaVersion: _version, context, ...job }) => ({
    ...job,
    facts: context,
  }));

const auditSchema = z.strictObject({
  action: z.enum([
    "crm_export_created",
    "import_rows_downloaded",
    "import_results_downloaded",
  ] satisfies ExportAuditAction[]),
  resource: z.enum(["import", "import_reversal", "switch"]),
  resourceId: identifierSchema,
  facts: factsSchema,
});

const loggedEvent = z.enum(["stage_changed", "progress_recorded"]);
const tracedWork = z.enum(["operation", "job_step"]);

const failureEvent = z.enum([
  "operation_failed",
  "job_step_failed",
  "page_load_failed",
]);

const systemJobs = z.enum(["import_sweep", "import_legal_hold"]);

export type SystemJob = z.output<typeof systemJobs>;

function safe<T>(schema: z.ZodType<T>, value: T): T {
  const parsed = schema.safeParse(value);

  if (!parsed.success) {
    throw new TypeError("A value is not allowed in identifier-only telemetry.");
  }

  return parsed.data;
}

function written(facts: SafeFacts): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(facts).flatMap(([key, value]) =>
      value === undefined
        ? []
        : [[key, value instanceof Date ? value.toISOString() : value]],
    ),
  );
}

function codeForStatus(status: number): OutcomeCode {
  switch (status) {
    case 401: {
      return "sign_in_needed";
    }

    case 403: {
      return "access_refused";
    }

    case 404: {
      return "import_not_found";
    }

    case 409: {
      return "changed_elsewhere";
    }

    case 408:
    case 425:
    case 429:
    case 503: {
      return "temporarily_unavailable";
    }

    default: {
      return status < 500 ? "request_refused" : "unexpected_failure";
    }
  }
}

interface Failure {
  readonly error: unknown;
  readonly facts: SafeFacts;
}

function failureOutcome({ error }: Failure): OutcomeCode {
  if (error instanceof ApiHttpError) {
    const known = outcomeCode.safeParse(error.safeOutcome?.code);

    if (known.success) {
      return known.data;
    }

    if (error.code === FRESH_PROOF_REQUIRED) {
      return "identity_check_needed";
    }
  }

  return codeForStatus(toApiHttpError(error).status);
}

const plainDatabaseError = z.object({
  message: z.string(),
  code: z.string(),
  details: z.string().nullable(),
  hint: z.string().nullable(),
});

function failureClass({ error }: Failure): string {
  if (error instanceof Error) {
    return ERROR_CLASSES.has(error.name) ? error.name : "Unknown";
  }

  return plainDatabaseError.safeParse(error).success
    ? "PostgrestError"
    : "Unknown";
}

export function identifier(value: string): Identifier {
  const parsed = identifierSchema.safeParse(value);

  if (!parsed.success) {
    throw new TypeError("An identifier-only field needs an identifier.");
  }

  return parsed.data;
}

export interface TelemetryPorts {
  readonly captureError: typeof captureError;
  readonly captureMessage: typeof captureMessage;
  readonly startTrace: (
    name: string,
    op: string,
  ) => {
    setAttributes: (attributes: Record<string, string | number>) => void;
    end: () => void;
  };
}

const sentryPorts: TelemetryPorts = {
  captureError: (...report) => {
    captureWithoutRequest(() => {
      captureError(...report);
    });
  },
  captureMessage: (...report) => {
    captureWithoutRequest(() => {
      captureMessage(...report);
    });
  },
  startTrace: startTransaction,
};

export function createTelemetry(ports: TelemetryPorts = sentryPorts) {
  const send = (deliver: () => void) => {
    try {
      deliver();
    } catch {
      console.error("[imports-migration] error_tracker_unavailable");
    }
  };

  return {
    log(event: z.output<typeof loggedEvent>, facts: SafeFacts): void {
      const name = safe(loggedEvent, event);
      const fields = written(safe(factsSchema, facts));
      console.info(`[imports-migration] ${name}`, fields);
    },

    trace(work: z.output<typeof tracedWork>, facts: SafeFacts) {
      const name = safe(tracedWork, work);
      const fields = written(safe(factsSchema, facts));

      const span = ports.startTrace(
        `imports-migration.${name}`,
        "imports-migration",
      );

      span.setAttributes(fields);

      return {
        end: () => {
          span.end();
        },
      };
    },

    reportFailure(
      event: z.output<typeof failureEvent>,
      failure: Failure,
    ): OutcomeCode {
      const name = safe(failureEvent, event);
      const facts = safe(factsSchema, failure.facts);
      const code = failureOutcome(failure);
      const failedClass = failureClass(failure);

      const fields = {
        ...written(facts),
        errorClass: failedClass,
        outcome: code,
      };

      console.error(`[imports-migration] ${name}`, fields);

      if (OUTCOMES[code].status < 500) {
        return code;
      }

      const reported = new Error(code);
      reported.name = failedClass;

      send(() => {
        ports.captureError(reported, fields);
      });

      return code;
    },

    reportFault(
      event: z.output<typeof failureEvent>,
      failure: Failure,
      systemJob: SystemJob,
    ): OutcomeCode {
      const name = safe(failureEvent, event);
      const facts = safe(factsSchema, failure.facts);
      const job = safe(systemJobs, systemJob);
      const failedClass = failureClass(failure);

      const fields = {
        ...written(facts),
        errorClass: failedClass,
        outcome: failureOutcome(failure),
      };

      console.error(`[imports-migration] ${name}`, fields);

      const reported = new Error("unexpected_failure");
      reported.name = failedClass;

      send(() => {
        ports.captureError(reported, fields, undefined, [
          "imports-migration",
          name,
          job,
          ...(facts.tenantId === undefined ? [] : [facts.tenantId]),
        ]);
      });

      return "unexpected_failure";
    },

    raiseSignal<Id extends MonitorId>(signal: RaisedSignal<Id>): boolean {
      const raised = safe(signalSchema, signal);
      const { comparison, limit, observed } = raised.threshold;

      if (comparison === "above" ? observed <= limit : observed >= limit) {
        return false;
      }

      const fields = {
        ...written(raised.facts),
        monitorId: raised.monitorId,
        owner: raised.owner,
        ...raised.threshold,
      };

      console.warn("[imports-migration] signal_raised", fields);
      send(() => {
        ports.captureMessage(
          `${raised.monitorId} for ${raised.owner}`,
          "warning",
          fields,
        );
      });

      return true;
    },

    recordMeasure(measure: z.output<typeof measureSchema>): void {
      const { measureId, facts } = safe(measureSchema, measure);
      console.info("[imports-migration] measure_recorded", {
        ...written(facts),
        measureId,
      });
    },
  };
}

export function reportWaitingImportFailure(capture = captureError): void {
  console.error("[imports-migration] waiting_import_request_failed");

  try {
    captureWithoutRequest(() => {
      capture(new Error("waiting_import_request_failed"));
    });
  } catch {
    console.error("[imports-migration] error_tracker_unavailable");
  }
}

export const waitingImportRequest = workflowDispatchRequestRowSchema.transform(
  mapWorkflowDispatchRequestRow,
);

export async function sendWaitingImport(
  deps: RequestWorkflowDispatchDeps,
  request: z.output<typeof waitingImportRequest>,
): Promise<"requested" | "failed"> {
  const { outcome } = await dispatchLedgerRequest(deps, request);

  return outcome === "failed" ? "failed" : "requested";
}

export const importFailure = z.object({
  import_id: z.guid(),
  code: z.enum(["repeated_failure", "write_not_confirmed"]),
});

export function signalImportFailure(
  ports: TelemetryPorts | undefined,
  tenantId: string,
  importId: string,
  outcome: OutcomeCode | null,
): void {
  if (outcome !== "repeated_failure" && outcome !== "write_not_confirmed") {
    return;
  }

  createTelemetry(ports).raiseSignal({
    monitorId: "M-Q19-3",
    owner: "engineering_on_call",
    threshold: { comparison: "above", limit: 0, observed: 1 },
    facts: {
      tenantId: identifier(tenantId),
      importId: identifier(importId),
      outcome,
    },
  });
}

export function jobPayload(job: z.output<typeof jobSchema>) {
  const { facts, ...envelope } = safe(jobSchema, job);

  return parseWorkflowEnvelopeOrThrow({
    ...envelope,
    schemaVersion: 1,
    context: written(facts),
  });
}

export type Job = z.output<typeof jobSchema>;

export function readJob(event: Json | undefined): Job | undefined {
  const envelope = jobEventSchema.safeParse(event);

  return envelope.success ? jobSchema.safeParse(envelope.data).data : undefined;
}

export type JobDispatcher = typeof dispatchWorkflowEvent;

export async function sendJob(
  job: Job & { readonly dispatchRequestId: Identifier },
  dispatch: JobDispatcher = dispatchWorkflowEvent,
): Promise<boolean> {
  const envelope = jobPayload(job);

  const { dispatched } = await dispatch({
    name: envelope.workflowName,
    envelope,
    dedupeId: workflowDispatchEventId(
      envelope.workflowName,
      job.dispatchRequestId,
    ),
  });

  if (!dispatched) {
    console.error(
      "[imports-migration] job_not_sent",
      written({ tenantId: job.tenantId, requestId: job.dispatchRequestId }),
    );
  }

  return dispatched;
}

export function safeAudit(
  audit: Pick<ReturnType<typeof createAuditLogger>, "logExport">,
) {
  return {
    async record(entry: z.output<typeof auditSchema>): Promise<void> {
      const { action, resource, resourceId, facts } = safe(auditSchema, entry);
      await audit.logExport(action, resource, resourceId, written(facts));
    },
  };
}
