import type { Saved } from "./import-records";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";
import type { sendJob } from "./telemetry";

export type StartedJob = Parameters<typeof sendJob>[0];

export type JobResult =
  | (Saved & { readonly job: StartedJob | undefined })
  | Refused;

interface Requested extends Saved {
  readonly request_id: string | null;
}

export interface JobSubject {
  readonly type:
    | "import"
    | "import_file"
    | "import_plan"
    | "import_reversal"
    | "import_review";
  readonly id: string;
  readonly planRevision: number;
  readonly personId: string;
}

interface Ended extends Saved {
  readonly request: {
    readonly id: string;
    readonly import_id: string;
    readonly context: {
      readonly planRevision: number;
      readonly chunk: number;
      readonly actorId: string;
    };
  } | null;
}

export const withNextJob = ({
  import: record,
  outcome,
  request,
}: Ended): Exclude<JobResult, Refused> => ({
  outcome,
  import: record,
  job:
    request === null
      ? undefined
      : {
          workflowName: "workflows/chunk.requested",
          tenantId: identifier(record.tenantId),
          subject: { type: "import", id: identifier(request.import_id) },
          dispatchRequestId: identifier(request.id),
          facts: {
            ...request.context,
            actorId: identifier(request.context.actorId),
          },
        },
});

export const startedJob = (
  tenantId: string,
  requestId: string,
  subject: JobSubject,
): StartedJob => ({
  workflowName: "workflows/chunk.requested",
  tenantId: identifier(tenantId),
  subject: { type: subject.type, id: identifier(subject.id) },
  dispatchRequestId: identifier(requestId),
  facts: {
    planRevision: subject.planRevision,
    chunk: 1,
    actorId: identifier(subject.personId),
  },
});

export function withJob(
  { import: record, outcome, request_id: requestId }: Requested,
  subject: JobSubject | undefined,
): Exclude<JobResult, Refused> {
  return {
    outcome,
    import: record,
    job:
      requestId === null || subject === undefined
        ? undefined
        : startedJob(record.tenantId, requestId, subject),
  };
}
