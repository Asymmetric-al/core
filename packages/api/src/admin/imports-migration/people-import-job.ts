import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { protectedAmong } from "./hold-rule";
import type { ProtectionOwners } from "./hold-rule";
import {
  duplicateAnswers,
  openImportChunk,
  readImportJob,
} from "./import-job-records";
import type {
  ChunkCounts,
  ImportChunkRecords,
  ImportChunkRows,
  RowOutcome,
} from "./import-job-records";
import { LIVE_IMPORT_OWNERS, PERSON_REFUSALS } from "./import-owners";
import type { ImportOwners } from "./import-owners";
import { LIVE_IMPORT_SOURCES, openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import { fillInRow, finishAddedRow } from "./row-writer";
import type { FillInOwners, WrittenRow } from "./row-writer";
import { ownPortWrites, personValues } from "./row-writes";
import { checkTarget, jobSwitchReader } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export interface PeopleImportJobPorts {
  readonly owners?:
    | (FillInOwners &
        Pick<ImportOwners, "addPerson" | "fileDuplicates"> &
        ProtectionOwners)
    | undefined;
  readonly sources?: ImportSources;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
}

type ChunkRow = ImportChunkRows["rows"][number];

type OpenSource = ReturnType<typeof openSource>;

interface RowToWrite {
  readonly row: ChunkRow;
  readonly source: OpenSource | undefined;
  readonly sourceId: string | undefined;
  readonly chosen: boolean;
  readonly separateFrom: readonly string[];
  readonly isProtected: boolean;
}

const identityOf = (importId: string, row: number) =>
  `import/${importId}/row/${row}`;

const personAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("added"),
    personId: z.guid(),
    leftOut: z.tuple([z.literal("email")]).optional(),
  }),
  z.object({
    outcome: z.literal("refused"),
    code: z.enum(PERSON_REFUSALS).catch("changed_since_check"),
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

function countsOf({
  added,
  not_added: refused,
  filled_in: filledIn,
  not_filled_in: notFilledIn,
  kept,
}: ChunkCounts) {
  const notAdded = refused + notFilledIn;
  const changedCount = added + filledIn + kept;

  const result =
    filledIn + notFilledIn + kept > 0
      ? { added, notAdded, filledIn, kept }
      : { added, notAdded };

  return { result, changedCount, rowCount: changedCount + notAdded };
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

  const bindingOf = async (
    { importId }: ReturnType<typeof factsOf>,
    { tenantId, personId: actorId }: AccessSubject,
    source: OpenSource | undefined,
    sourceId: string,
  ) => {
    const prepared = await source?.prepare(
      { tenantId, actorId, runId: importId },
      sourceId,
    );

    if (prepared?.outcome !== "prepared") {
      throw new Error("unexpected_failure");
    }

    return prepared.binding;
  };

  const addRow = async (
    facts: ReturnType<typeof factsOf>,
    actingPerson: AccessSubject,
    chunk: ImportChunkRows,
    writing: RowToWrite,
  ): Promise<WrittenRow> =>
    await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        const { importId } = facts;

        const { row, source, sourceId, chosen, separateFrom, isProtected } =
          writing;

        const { ordinal, effects } = row;

        const origin = { kind: "import", importId, row: ordinal } as const;

        const write = {
          actingPerson,
          identity: `import/${importId}/plan/${chunk.plan_revision}/row/${ordinal}`,
          origin,
        };

        if (isProtected) {
          const reasonCode = "changed_since_check";

          return {
            outcome:
              row.planned === "new"
                ? { row: ordinal, reasonCode }
                : { row: ordinal, matched: "not_filled_in", reasonCode },
            isLost: false,
          };
        }

        const binding =
          sourceId === undefined
            ? undefined
            : await bindingOf(facts, actingPerson, source, sourceId);

        if (row.planned !== "new") {
          return await fillInRow(
            owners,
            { ...write, binding, chosen },
            chunk,
            row,
          );
        }

        const answer = personAnswer.parse(
          await owners.addPerson({
            actingPerson,
            identity: identityOf(importId, ordinal),
            origin,
            values: personValues(chunk.use, effects),
            restrictions: ownPortWrites(chunk.use, {
              effects,
              householdRows: row.household_rows,
            }).restrictions,
            binding,
            separateFrom,
          }),
        );

        if (answer.outcome === "authority_lost") {
          return { outcome: undefined, isLost: true };
        }

        return answer.outcome === "added"
          ? await finishAddedRow(owners, write, chunk, row, answer)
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
    rows: readonly RowToWrite[],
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

  const readSourcesOf = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
    rows: readonly ChunkRow[],
  ): Promise<readonly RowToWrite[] | "authority_lost"> => {
    if (rows.length === 0) {
      return [];
    }

    const facts = factsOf(work, actingPerson);

    const found = await usable(
      work,
      await runImportsStep(facts, records.readSources, telemetry),
    );

    if (found === "authority_lost") {
      return found;
    }

    const source = found.source && openSource(sources, found.source);
    const known = new Map(found.rows.map((each) => [each.row, each]));

    const asked = rows.map((row) => {
      const its = known.get(row.ordinal);

      if (its === undefined) {
        throw new Error("unexpected_failure");
      }

      const separateFrom = its.separate_from ?? [];

      return {
        row,
        source,
        sourceId: its.source_id ?? undefined,
        chosen: its.chosen,
        separateFrom,
        people: [
          ...(its.fitted_record_ids ?? []),
          ...(row.planned === "new" ? separateFrom : [row.record_id]),
        ],
      };
    });

    const guarded = await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        return await protectedAmong(owners, actingPerson, [
          ...new Set(asked.flatMap(({ people }) => people)),
        ]);
      },
      telemetry,
    );

    return asked.map(({ people, ...writing }) => ({
      ...writing,
      isProtected: people.some((id) => guarded.has(id)),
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

          const fitted = unfiled.rows.filter(
            ({ reason_code: reason }) => reason !== "address_from_service",
          );

          const answers =
            fitted.length === 0
              ? []
              : duplicateAnswers.parse(
                  await owners.fileDuplicates({
                    actingPerson,
                    importId: facts.importId,
                    people: fitted.map((added) => ({
                      identity: `${identityOf(facts.importId, added.row)}/duplicate`,
                      row: added.row,
                      personId: added.added_record_id,
                      matchedId: added.matched_id ?? undefined,
                      reason: added.reason_code,
                    })),
                  }),
                );

          if (answers.length !== fitted.length) {
            throw new Error("unexpected_failure");
          }

          const answerOf = new Map(
            fitted.map(({ row }, index) => [row, answers[index]]),
          );

          return await records.recordFiled(
            unfiled.rows.map(({ row }) => ({
              row,
              answer: answerOf.get(row) ?? { outcome: "nothing_to_file" },
            })),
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

      const rows = await readSourcesOf(work, actingPerson, records, chunk.rows);

      if (rows === "authority_lost") {
        return lost;
      }

      const { outcomes, isLost, failure } =
        chunk.use === null
          ? { outcomes: [], isLost: false, failure: undefined }
          : await addRows(work, actingPerson, chunk, rows);

      if (failure !== undefined && outcomes.length === 0) {
        throw failure.error;
      }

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

      if (chunk.use === null && recorded.status === "importing") {
        throw new Error("unexpected_failure");
      }

      const { result, rowCount, changedCount } = countsOf(
        recorded.chunk_counts,
      );

      if (outcomes.length > 0) {
        reports.log("progress_recorded", {
          ...facts,
          stage: recorded.status,
          rowCount,
          changedCount,
        });
      }

      if (failure !== undefined) {
        throw failure.error;
      }

      if (isLost) {
        return lost;
      }

      if (
        recorded.status === "importing" &&
        work.offset + work.chunkSize < chunk.row_count
      ) {
        return { result, hasNext: true };
      }

      const filed = await fileDuplicates(work, actingPerson, records);

      return {
        result,
        hasNext: filed !== "authority_lost" && filed.more,
      };
    }),
  };
}
