import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import {
  duplicateAnswers,
  openImportChunk,
  readImportJob,
} from "./import-job-records";
import type { ImportChunkRecords, RowOutcome } from "./import-job-records";
import { LIVE_IMPORT_OWNERS, PERSON_REFUSALS } from "./import-owners";
import type { ImportOwners } from "./import-owners";
import { LIVE_IMPORT_SOURCES, openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import { checkTarget, jobSwitchReader } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export interface PeopleImportJobPorts {
  readonly owners?:
    | Pick<ImportOwners, "addPerson" | "fileDuplicates" | "personAdded">
    | undefined;
  readonly sources?: ImportSources;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
}

type ChunkRows = Exclude<
  Awaited<ReturnType<ImportChunkRecords["readRows"]>>,
  string
>["rows"];

type OpenSource = ReturnType<typeof openSource>;

interface RowToAdd {
  readonly row: ChunkRows[number];
  readonly source: OpenSource | undefined;
  readonly sourceId: string | undefined;
}

const identityOf = (importId: string, row: number) =>
  `import/${importId}/row/${row}`;

const personAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added"), personId: z.guid() }),
  z.object({
    outcome: z.literal("refused"),
    code: z.enum(PERSON_REFUSALS).catch("owner_refused"),
  }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const addedSchema = z.object({ personId: z.guid() }).optional();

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
  sources = LIVE_IMPORT_SOURCES,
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

  const lookUp = async (
    { tenantId, personId: actorId }: AccessSubject,
    source: OpenSource | undefined,
    sourceId: string,
  ) => {
    if (source === undefined) {
      throw new Error("source_not_named");
    }

    const found = await source.lookUp({ tenantId, actorId }, sourceId);

    if (found.outcome === "refused") {
      throw new Error("temporarily_unavailable");
    }

    return found.outcome;
  };

  const bind = async (
    { importId }: ReturnType<typeof factsOf>,
    { tenantId, personId: actorId }: AccessSubject,
    {
      source,
      sourceId,
      personId,
    }: Pick<RowToAdd, "source"> & {
      readonly sourceId: string;
      readonly personId: string;
    },
  ) => {
    const bound = await source?.bind(
      { tenantId, actorId, runId: importId },
      sourceId,
      personId,
    );

    if (
      bound === undefined ||
      (bound.outcome === "refused" && bound.code !== "binding_target_conflict")
    ) {
      throw new Error("unexpected_failure");
    }
  };

  const addRow = async (
    facts: ReturnType<typeof factsOf>,
    actingPerson: AccessSubject,
    { row: { ordinal, effects }, source, sourceId }: RowToAdd,
  ): Promise<RowOutcome | "authority_lost"> =>
    await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        const identity = identityOf(facts.importId, ordinal);

        if (sourceId !== undefined) {
          const known = await lookUp(actingPerson, source, sourceId);

          if (known !== "unbound") {
            const earlier = addedSchema.parse(
              await owners.personAdded({ actingPerson, identity }),
            );

            return earlier === undefined
              ? {
                  row: ordinal,
                  reasonCode:
                    known === "bound" ? "person_exists" : "owner_refused",
                }
              : { row: ordinal, addedRecordId: earlier.personId };
          }
        }

        const answer = personAnswer.parse(
          await owners.addPerson({
            actingPerson,
            identity,
            origin: { kind: "import", importId: facts.importId, row: ordinal },
            values: effects,
          }),
        );

        if (answer.outcome === "authority_lost") {
          return answer.outcome;
        }

        if (answer.outcome === "added" && sourceId !== undefined) {
          await bind(facts, actingPerson, {
            source,
            sourceId,
            personId: answer.personId,
          });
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
    rows: readonly RowToAdd[],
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

  const readSourcesOf = async (
    work: ActingWork,
    facts: ReturnType<typeof factsOf>,
    records: ImportChunkRecords,
    rows: ChunkRows,
  ): Promise<readonly RowToAdd[] | "authority_lost"> => {
    if (rows.length === 0) {
      return [];
    }

    const found = await usable(
      work,
      await runImportsStep(facts, records.readSources, telemetry),
    );

    if (found === "authority_lost") {
      return found;
    }

    const source = found.source && openSource(sources, found.source);
    const ids = new Map(found.rows.map(({ row, source_id: id }) => [row, id]));

    return rows.map((row) => ({
      row,
      source,
      sourceId: ids.get(row.ordinal),
    }));
  };

  const fileDuplicates = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
  ): Promise<{ readonly more: boolean } | "authority_lost"> => {
    const facts = factsOf(work, actingPerson);

    const unfiled = await usable(
      work,
      await runImportsStep(facts, records.readUnfiled, telemetry),
    );

    if (unfiled === "authority_lost" || unfiled.rows.length === 0) {
      return unfiled;
    }

    const recorded = await usable(
      work,
      await runImportsStep(
        facts,
        async () => {
          if (owners === undefined) {
            throw new Error("people_import_not_ready");
          }

          const answers = duplicateAnswers.parse(
            await owners.fileDuplicates({
              actingPerson,
              importId: facts.importId,
              people: unfiled.rows.map((added) => ({
                identity: `${identityOf(facts.importId, added.row)}/duplicate`,
                row: added.row,
                personId: added.added_record_id,
                matchedId: added.matched_id ?? undefined,
                reason: added.reason_code,
              })),
            }),
          );

          if (answers.length !== unfiled.rows.length) {
            throw new Error("unexpected_failure");
          }

          return await records.recordFiled(
            unfiled.rows.flatMap(({ row }, index) => {
              const answer = answers[index];

              return answer === undefined ? [] : [{ row, answer }];
            }),
          );
        },
        telemetry,
      ),
    );

    return recorded === "authority_lost" ? recorded : unfiled;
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

      const rows = await readSourcesOf(work, facts, records, chunk.rows);

      if (rows === "authority_lost") {
        return lost;
      }

      const { outcomes, isLost, failure } = await addRows(
        work,
        actingPerson,
        rows,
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
        return lost;
      }

      const result = { added, notAdded: outcomes.length - added };

      if (!isFinished && work.offset + work.chunkSize < chunk.row_count) {
        return { result, hasNext: true };
      }

      const filed = await fileDuplicates(work, actingPerson, records);

      return { result, hasNext: filed !== "authority_lost" && filed.more };
    }),
  };
}
