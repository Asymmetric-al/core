import { importProfiles } from "@asym/lib/import/profiles";

import { createActingPersonCarrier, HEAVY_JOBS } from "./acting-person";
import type { ImportJob, JobAuthority } from "./acting-person";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { leasedStep } from "./job-step";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";
import type { PeopleCorrection } from "./people-reversal";
import {
  giveUpReversal,
  openReversalJob,
  readReversalJob,
} from "./reversal-job-records";
import type { ReversalJobRecords } from "./reversal-job-records";
import { prepareBatch } from "./reversal-prepare-step";
import { runBatch } from "./reversal-run-step";
import type { Hindrance } from "./reversal-steps";
import { identifier, signalImportFailure } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

const SUBJECT = "import_reversal";
const NOTICE = "import_reversal_notice";
const REVERSE = { key: "imports.reverse" } as const;
const PREPARATION = 1;
const CHANGES_PER_PAGE = 1000;
const CORRECTIONS_PER_BATCH = 200;

export interface ReversalJobPorts {
  readonly people?: PeopleCorrection | undefined;
  readonly access?: AccessPorts;
  readonly telemetry?: TelemetryPorts;
}

export function createReversalJob({
  people = LIVE_PEOPLE_CORRECTION,
  access,
  telemetry,
}: ReversalJobPorts = {}): ImportJob {
  const carrier = createActingPersonCarrier({
    access,
    telemetry,
    openRecords: openReversalJob,
    readAuthority: async (
      ref,
      client,
    ): Promise<JobAuthority | "paused" | undefined> => {
      const job = await readReversalJob(client, ref);

      if (
        !job ||
        job.refusal === "gone" ||
        ref.subject.type !== SUBJECT ||
        ref.subject.id !== job.reversal_id ||
        ref.planRevision !== job.generation ||
        ref.chunk !== job.chunk
      ) {
        return undefined;
      }

      const isStopping = Boolean(job.refusal);
      const isRun = job.generation !== PREPARATION;

      if (!people && !isStopping && !isRun) {
        return "paused";
      }

      return {
        actingPerson: {
          tenantId: identifier(job.tenant_id),
          personId: identifier(job.acting_profile_id),
        },
        needs: [REVERSE],
        isStopping,
        settlesLoss: true,
        settlesPause: isRun,
      };
    },
  });

  const hindranceNow = async (
    actingPerson: AccessSubject,
    records: ReversalJobRecords,
  ): Promise<Hindrance | undefined> => {
    const reversal = await records.switchState();

    if (!reversal.on) {
      return reversal.code === "import_reversal_off"
        ? reversal.code
        : "switch_unknown";
    }

    const { authority } = await carrier.checkAuthority(actingPerson.tenantId, {
      actingPerson,
      needs: [REVERSE],
    });

    if (authority === "intact") {
      return undefined;
    }

    return authority === "lost" ? "authority_lost" : "authority_unknown";
  };

  return {
    subjectType: SUBJECT,
    mismatchReason: carrier.mismatchReason,
    sendsWaiting: true,
    waitingSubjects: [
      HEAVY_JOBS,
      {
        types: [NOTICE],
        resolveId: async ({ subject }) => await Promise.resolve(subject.id),
      },
    ],
    boundaryCheck: carrier.boundaryCheck,
    limits: async ({ planRevision }) =>
      await Promise.resolve({
        chunkSize:
          planRevision === PREPARATION
            ? CHANGES_PER_PAGE
            : CORRECTIONS_PER_BATCH,
        leaseSeconds: importProfiles.current("staff-import").leaseSeconds,
      }),
    onGivenUp: async (ref, client, token) => {
      const failure = await giveUpReversal(client, ref, token);

      if (failure?.code === "repeated_failure") {
        signalImportFailure(
          telemetry,
          ref.tenantId,
          failure.import_id,
          failure.code,
        );
      }
    },
    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const step = {
        actingPerson,
        records,
        hindranceNow: async () => await hindranceNow(actingPerson, records),
        underLease: leasedStep(
          work,
          {
            tenantId: identifier(work.tenantId),
            requestId: identifier(work.dispatchRequestId),
            reversalId: identifier(work.subject.id),
          },
          telemetry,
        ),
        renew: work.renew,
      };

      return work.planRevision === PREPARATION
        ? await prepareBatch(step, people)
        : await runBatch(step, people);
    }),
  };
}
