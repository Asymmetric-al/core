import type { Saved } from "./import-records";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";
import type { sendJob } from "./telemetry";

type StartedJob = Parameters<typeof sendJob>[0];

export type JobResult =
  | (Saved & { readonly job: StartedJob | undefined })
  | Refused;

interface Requested extends Saved {
  readonly request_id: string | null;
}

export interface JobSubject {
  readonly type: "import" | "import_file" | "import_plan";
  readonly id: string;
  readonly planRevision: number;
  readonly personId: string;
}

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
        : {
            workflowName: "workflows/chunk.requested",
            tenantId: identifier(record.tenantId),
            subject: { type: subject.type, id: identifier(subject.id) },
            dispatchRequestId: identifier(requestId),
            facts: {
              planRevision: subject.planRevision,
              chunk: 1,
              actorId: identifier(subject.personId),
            },
          },
  };
}
