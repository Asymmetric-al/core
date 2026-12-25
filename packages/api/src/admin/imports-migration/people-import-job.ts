import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { openImportChunk, readImportJob } from "./import-job-records";
import type { ImportChunkRows, RowOutcome } from "./import-job-records";
import { LIVE_IMPORT_OWNERS, PERSON_REFUSALS } from "./import-owners";
import type { ImportOwners } from "./import-owners";
import { runImportsStep } from "./job-step";
import { fillInRow, finishAddedRow } from "./row-writer";
import type { FillInOwners, WrittenRow } from "./row-writer";
import { ownPortWrites, personValues } from "./row-writes";
import { checkTarget, jobSwitchReader } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export interface PeopleImportJobPorts {
  readonly owners?:
    | (FillInOwners & Pick<ImportOwners, "addPerson">)
    | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
}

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

function countsOf(outcomes: readonly RowOutcome[]) {
  const matched = (wanted: string) =>
    outcomes.filter(
      (outcome) => "matched" in outcome && outcome.matched === wanted,
    ).length;

  const added = outcomes.filter((outcome) => "addedRecordId" in outcome).length;
  const filledIn = matched("filled_in");
  const kept = matched("kept");

  const counts = {
    added,
    notAdded: outcomes.length - added - filledIn - kept,
  };

  return outcomes.some((outcome) => "matched" in outcome)
    ? { ...counts, filledIn, kept }
    : counts;
}

export function createPeopleImportJob({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  telemetry,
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
    chunk: ImportChunkRows,
    row: ImportChunkRows["rows"][number],
  ): Promise<WrittenRow> =>
    await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        const { importId } = facts;
        const { ordinal, effects } = row;

        const origin = { kind: "import", importId, row: ordinal } as const;

        const write = {
          actingPerson,
          identity: `import/${importId}/plan/${chunk.plan_revision}/row/${ordinal}`,
          origin,
        };

        if (row.planned !== "new") {
          return await fillInRow(owners, write, chunk, row);
        }

        const answer = personAnswer.parse(
          await owners.addPerson({
            actingPerson,
            identity: `import/${importId}/row/${ordinal}`,
            origin,
            values: personValues(chunk.use, effects),
            restrictions: ownPortWrites(chunk.use, {
              effects,
              householdRows: row.household_rows,
            }).restrictions,
          }),
        );

        if (answer.outcome === "authority_lost") {
          return { outcome: undefined, isLost: true };
        }

        return answer.outcome === "added"
          ? await finishAddedRow(owners, write, chunk, row, answer.personId)
          : {
              outcome: { row: ordinal, reasonCode: answer.code },
              isLost: false,
            };
      },
      telemetry,
    );

  const addRows = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    chunk: ImportChunkRows,
  ) => {
    const facts = factsOf(work, actingPerson);
    const outcomes: RowOutcome[] = [];
    const renewAfter = (work.leaseSeconds * 1000) / 2;
    let renewedAt = Date.now();

    try {
      for (const row of chunk.rows) {
        if (Date.now() - renewedAt >= renewAfter) {
          await work.renew();
          renewedAt = Date.now();
        }

        const { outcome, isLost } = await addRow(
          facts,
          actingPerson,
          chunk,
          row,
        );

        if (outcome !== undefined) {
          outcomes.push(outcome);
        }

        if (isLost) {
          return { outcomes, isLost, failure: undefined };
        }
      }
    } catch (error) {
      return { outcomes, isLost: false, failure: { error } };
    }

    return { outcomes, isLost: false, failure: undefined };
  };

  return {
    subjectType: "import",
    mismatchReason: carrier.mismatchReason,

    boundaryCheck: async (ref, client) => {
      if (owners === undefined) {
        return { proceed: false, paused: true };
      }

      const kind = await checkTarget(
        jobSwitchReader(client, ref.dispatchRequestId),
        ref.tenantId,
        "people_import",
        registry,
      );

      if (!kind.on) {
        return kind.code === "switch_unreadable"
          ? { proceed: false, paused: true }
          : { proceed: false, reason: kind.code };
      }

      return await carrier.boundaryCheck(ref, client);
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
        chunk,
      );

      let isFinished = false;

      const counts = countsOf(outcomes);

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
          changedCount: outcomes.length - counts.notAdded,
        });
      }

      if (failure !== undefined) {
        throw failure.error;
      }

      if (isLost) {
        return lost;
      }

      return {
        result: counts,
        hasNext: !isFinished && work.offset + work.chunkSize < chunk.row_count,
      };
    }),
  };
}
