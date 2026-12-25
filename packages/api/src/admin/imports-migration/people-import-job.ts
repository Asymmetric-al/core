import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import {
  isWaitingImport,
  openImportChunk,
  readImportJob,
  startWaitingImport,
  stopImport,
} from "./import-job-records";
import type { ImportChunkRecords, RowOutcome } from "./import-job-records";
import { LIVE_IMPORT_OWNERS, PERSON_REFUSALS } from "./import-owners";
import type { ImportOwners } from "./import-owners";
import { runImportsStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { checkPlanCurrent } from "./plan-currency";
import { checkTarget, jobSwitchReader, NO_SWITCH_PAUSE } from "./switch-state";
import type { SwitchPause } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export interface PeopleImportJobPorts {
  readonly owners?:
    | Pick<ImportOwners, "addPerson" | "custody" | "peopleFields">
    | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
  readonly switchPause?: SwitchPause;
}

type Boundary = Awaited<ReturnType<ImportJob["boundaryCheck"]>>;

type Checked = Parameters<ImportJob["boundaryCheck"]>;

const PAUSED = { proceed: false, paused: true } as const satisfies Boundary;

const refusedFor = (reason: OutcomeCode): Boundary => ({
  proceed: false,
  reason,
});

type ChunkRows = Exclude<
  Awaited<ReturnType<ImportChunkRecords["readRows"]>>,
  string
>["rows"];

const personAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added"), personId: z.guid() }),
  z.object({
    outcome: z.literal("refused"),
    code: z.enum(PERSON_REFUSALS).catch("owner_refused"),
  }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const factsOf = (work: ActingWork, { personId }: AccessSubject) =>
  ({
    tenantId: identifier(work.tenantId),
    importId: identifier(work.subject.id),
    requestId: identifier(work.dispatchRequestId),
    actorId: personId,
    planRevision: work.planRevision,
    chunk: work.chunk,
  }) satisfies SafeFacts;

async function usable<Answer>(
  work: ActingWork,
  answer: Answer | "lease_lost" | "refused",
): Promise<Answer> {
  if (answer === "lease_lost") {
    await work.renew();

    throw new Error("unexpected_failure");
  }

  if (answer === "refused") {
    throw new NonRetriableError("job_request_refused");
  }

  return answer;
}

export function createPeopleImportJob({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  telemetry,
  switchPause = NO_SWITCH_PAUSE,
}: PeopleImportJobPorts = {}): ImportJob {
  const carrier = createActingPersonCarrier({
    readAuthority: async (ref, client) => await readImportJob(client, ref),
    openRecords: openImportChunk,
    access,
    telemetry,
  });

  const reports = createTelemetry(telemetry);

  const addRow = async (
    facts: ReturnType<typeof factsOf>,
    actingPerson: AccessSubject,
    { ordinal, effects }: ChunkRows[number],
  ): Promise<RowOutcome | "authority_lost"> =>
    await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        const answer = personAnswer.parse(
          await owners.addPerson({
            actingPerson,
            identity: `import/${facts.importId}/row/${ordinal}`,
            origin: { kind: "import", importId: facts.importId, row: ordinal },
            values: effects,
          }),
        );

        if (answer.outcome === "authority_lost") {
          return answer.outcome;
        }

        return answer.outcome === "added"
          ? { row: ordinal, addedRecordId: answer.personId }
          : { row: ordinal, reasonCode: answer.code };
      },
      telemetry,
    );

  const addRows = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    rows: ChunkRows,
  ) => {
    const facts = factsOf(work, actingPerson);
    const outcomes: RowOutcome[] = [];
    const renewAfter = (work.leaseSeconds * 1000) / 2;
    let renewedAt = Date.now();

    try {
      for (const row of rows) {
        if (Date.now() - renewedAt >= renewAfter) {
          await work.renew();
          renewedAt = Date.now();
        }

        const outcome = await addRow(facts, actingPerson, row);

        if (outcome === "authority_lost") {
          return { outcomes, isLost: true, failure: undefined };
        }

        outcomes.push(outcome);
      }
    } catch (error) {
      return { outcomes, isLost: false, failure: { error } };
    }

    return { outcomes, isLost: false, failure: undefined };
  };

  const step = async <Answer>(
    [ref]: Checked,
    task: () => Promise<Answer>,
  ): Promise<Answer> =>
    await runImportsStep(
      {
        tenantId: identifier(ref.tenantId),
        requestId: identifier(ref.dispatchRequestId),
      },
      task,
      telemetry,
    );

  const stopWith = async (
    checked: Checked,
    code: OutcomeCode,
    isStartCheck = false,
  ): Promise<Boundary> => {
    const [ref, client] = checked;

    const isStopped = await step(
      checked,
      async () => await stopImport(client, ref, code, isStartCheck),
    );

    return isStopped ? refusedFor(code) : PAUSED;
  };

  const whyNotStarted = async (
    checked: Checked,
    ports: NonNullable<typeof owners>,
  ): Promise<Boundary | undefined> => {
    const [ref, client] = checked;

    const code = await step(checked, async () => {
      const job = await readImportJob(client, ref);

      if (job === "authority_lost") {
        return job;
      }

      if (job?.waiting?.isOutOfDate === true) {
        return "check_out_of_date";
      }

      return job?.waiting === undefined
        ? undefined
        : await checkPlanCurrent(ports, job.actingPerson, job.waiting);
    });

    if (code === "file_being_checked") {
      return PAUSED;
    }

    if (code !== undefined) {
      return await stopWith(checked, code, true);
    }

    const answer = await step(
      checked,
      async () => await startWaitingImport(client, ref),
    );

    if (answer === "started") {
      return undefined;
    }

    if (answer === "not_switched_on" || answer === "other_import_running") {
      return PAUSED;
    }

    return refusedFor(
      answer === "lease_lost" || answer === "refused"
        ? "job_request_refused"
        : answer,
    );
  };

  return {
    subjectType: "import",
    mismatchReason: carrier.mismatchReason,
    sendsWaiting: true,

    boundaryCheck: async (ref, client) => {
      if (owners === undefined) {
        return PAUSED;
      }

      const checked: Checked = [ref, client];

      const isWaiting = await step(
        checked,
        async () => await isWaitingImport(client, ref),
      );

      const kind = await checkTarget(
        jobSwitchReader(client, ref.dispatchRequestId),
        ref.tenantId,
        "people_import",
        registry,
      );

      if (!kind.on) {
        return isWaiting || kind.code === "switch_unreadable"
          ? PAUSED
          : await stopWith(checked, kind.code);
      }

      if (isWaiting && (await switchPause(ref.tenantId))) {
        return PAUSED;
      }

      const boundary = await carrier.boundaryCheck(ref, client);

      if ("reason" in boundary && boundary.reason === "authority_lost") {
        const stopped = await stopWith(checked, boundary.reason, isWaiting);

        return "paused" in stopped ? stopped : boundary;
      }

      return boundary.proceed && isWaiting
        ? ((await whyNotStarted(checked, owners)) ?? boundary)
        : boundary;
    },

    limits: async (ref, client) =>
      await runImportsStep(
        {
          tenantId: identifier(ref.tenantId),
          requestId: identifier(ref.dispatchRequestId),
        },
        async () => {
          const job = await readImportJob(client, ref);

          if (job === "authority_lost") {
            throw new Error("temporarily_unavailable");
          }

          if (job === undefined) {
            throw new NonRetriableError("job_request_refused");
          }

          const { chunkRows, leaseSeconds } = importProfiles.exact(
            job.profile.id,
            job.profile.version,
          );

          return { chunkSize: chunkRows, leaseSeconds };
        },
        telemetry,
      ),

    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const facts = factsOf(work, actingPerson);

      const lost = {
        stopped: "authority_lost" as const,
        actorId: actingPerson.personId,
      };

      const chunk = await usable(
        work,
        await runImportsStep(facts, records.readRows, telemetry),
      );

      if (chunk === "authority_lost") {
        return lost;
      }

      const { outcomes, isLost, failure } = await addRows(
        work,
        actingPerson,
        chunk.rows,
      );

      let isFinished = false;

      const added = outcomes.filter(
        (outcome) => "addedRecordId" in outcome,
      ).length;

      if (outcomes.length > 0 || isLost) {
        const recorded = await usable(
          work,
          await runImportsStep(
            facts,
            async () => await records.recordOutcomes(outcomes),
            telemetry,
          ),
        );

        if (recorded === "authority_lost") {
          return lost;
        }

        isFinished = recorded.status !== "importing";

        reports.log("progress_recorded", {
          ...facts,
          stage: recorded.status,
          rowCount: outcomes.length,
          changedCount: added,
        });
      }

      if (failure !== undefined) {
        throw failure.error;
      }

      if (isLost) {
        await records.stop(lost.stopped);

        return lost;
      }

      return {
        result: { added, notAdded: outcomes.length - added },
        hasNext: !isFinished && work.offset + work.chunkSize < chunk.row_count,
      };
    }),
  };
}
