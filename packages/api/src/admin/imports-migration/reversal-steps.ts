import type { ImportJob } from "./acting-person";
import type { AccessSubject } from "./access-subject";
import type { OutcomeCode } from "./outcome-codes";
import type {
  AbandonCode,
  InterruptCode,
  ReversalJobRecords,
  StopCode,
} from "./reversal-job-records";

export type ReversalPart = Awaited<ReturnType<ImportJob["processChunk"]>>;

export type Hindrance =
  | "import_reversal_off"
  | "switch_unknown"
  | "authority_lost"
  | "authority_unknown";

export interface ReversalStep {
  readonly actingPerson: AccessSubject;
  readonly records: ReversalJobRecords;
  readonly hindranceNow: () => Promise<Hindrance | undefined>;
  readonly underLease: <Answer>(run: () => Promise<Answer>) => Promise<Answer>;
  readonly renew: () => Promise<string>;
}

export const REFUSED = {
  stopped: "job_request_refused",
} as const satisfies ReversalPart;

export const STOPPED_AS = {
  superseded: "reversal_out_of_date",
  window_closed: "reversal_window_closed",
  authority_lost: "authority_lost",
  organization_suspended: "organization_suspended",
  import_reversal_off: "import_reversal_off",
  switch_unknown: "switch_unreadable",
  evidence_unavailable: "reversal_evidence_missing",
  repeated_failure: "repeated_failure",
} as const satisfies Readonly<Record<AbandonCode | StopCode, OutcomeCode>>;

export async function interruptReversal(
  records: ReversalJobRecords,
  code: InterruptCode,
): Promise<ReversalPart> {
  const answer = await records.interrupt(code);

  switch (answer?.outcome) {
    case "abandoned":
    case "stopped": {
      return { stopped: STOPPED_AS[answer.code] };
    }

    case "paused": {
      return { paused: true };
    }

    case "unchanged":
    case undefined: {
      return REFUSED;
    }

    default: {
      throw new Error("unexpected_failure", {
        cause: answer satisfies never,
      });
    }
  }
}
