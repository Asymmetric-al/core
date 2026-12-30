import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { whyNotWritten } from "./field-rights";
import { protectedAmong } from "./hold-rule";
import type { ProtectionOwners } from "./hold-rule";
import { openCleanFile } from "./import-files";
import {
  duplicateAnswers,
  isWaitingImport,
  openImportChunk,
  readImportJob,
  startWaitingImport,
  stopImport,
} from "./import-job-records";
import type {
  ImportChunkRecords,
  ImportChunkRows,
  RowOutcome,
  WaitingImport,
} from "./import-job-records";
import { LIVE_IMPORT_OWNERS, PERSON_REFUSALS } from "./import-owners";
import type {
  ImportedPerson,
  ImportOwners,
  ImportWrite,
} from "./import-owners";
import { LIVE_IMPORT_SOURCES, openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { planRefusal } from "./plan-currency";
import { fillInRow, finishAddedRow } from "./row-writer";
import type { FillInOwners, WrittenRow } from "./row-writer";
import {
  matchedIdentities,
  ownPortWrites,
  personIdentity,
  personValues,
  planIdentity,
  sourceFieldsOf,
} from "./row-writes";
import { checkTarget, jobSwitchReader, NO_SWITCH_PAUSE } from "./switch-state";
import type { SwitchPause } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";
import { createWriteGate, writtenAmong } from "./write-gate";
import type { GateOwners, KnownWrites } from "./write-gate";

export interface PeopleImportJobPorts {
  readonly owners?:
    | (FillInOwners &
        Pick<
          ImportOwners,
          "addPerson" | "custody" | "fileDuplicates" | "peopleFields"
        > &
        GateOwners &
        ProtectionOwners)
    | undefined;
  readonly sources?: ImportSources;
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

type ChunkRow = ImportChunkRows["rows"][number];

const NOTHING_KNOWN: KnownWrites = new Map();

type OpenSource = ReturnType<typeof openSource>;

interface RowToWrite {
  readonly row: ChunkRow;
  readonly source: OpenSource | undefined;
  readonly sourceId: string | undefined;
  readonly chosen: boolean;
  readonly separateFrom: readonly string[];
  readonly isProtected: boolean;
}

async function whyOutOfDate(
  owners: Pick<ImportOwners, "custody" | "peopleFields">,
  actingPerson: AccessSubject,
  { upload, content, mappingVersion }: WaitingImport,
): Promise<OutcomeCode | undefined> {
  const catalog = await owners.peopleFields(actingPerson);
  const file = await openCleanFile(owners, upload, catalog.fields);

  return "outcome" in file
    ? file.code
    : planRefusal(content, file, catalog, { version: mappingVersion });
}

const personAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added"), personId: z.guid() }),
  z.object({
    outcome: z.literal("refused"),
    code: z.enum(PERSON_REFUSALS).catch("changed_since_check"),
  }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const mayBeWritten = (
  { lost_fields: lost }: ImportChunkRows,
  { row, isProtected }: RowToWrite,
) => isProtected || row.withheld.some((field) => lost.includes(field));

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
  sources = LIVE_IMPORT_SOURCES,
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

  const addPerson = async (
    ports: NonNullable<typeof owners>,
    chunk: ImportChunkRows,
    row: ChunkRow,
    write: ImportWrite,
    known: KnownWrites,
    person: () => Promise<Pick<ImportedPerson, "binding" | "separateFrom">>,
  ): Promise<WrittenRow> => {
    const { actingPerson, origin } = write;
    const { ordinal, effects, household_rows: householdRows } = row;
    const identity = personIdentity(origin.importId, ordinal);
    const question = { actingPerson, importId: origin.importId };

    const finish = async (personId: string) =>
      await finishAddedRow(
        ports,
        createWriteGate(ports, question, known, false),
        write,
        chunk,
        row,
        personId,
      );

    const earlier = known.get(identity);

    if (earlier !== undefined) {
      return await finish(earlier.personId);
    }

    const { binding, separateFrom } = await person();
    const values = personValues(chunk.use, effects);

    const { restrictions } = ownPortWrites(chunk.use, {
      effects,
      householdRows,
    });

    const passed = await createWriteGate(
      ports,
      question,
      known,
      false,
    )({
      identity,
      fields: [
        ...values.map(({ field }) => field),
        ...restrictions,
        ...(binding === undefined ? [] : sourceFieldsOf(chunk.use, effects)),
      ],
      write: async () =>
        personAnswer.parse(
          await ports.addPerson({
            actingPerson,
            identity,
            origin,
            values,
            restrictions,
            binding,
            separateFrom,
          }),
        ),
    });

    if (passed.by === "right_ended") {
      return { outcome: undefined, isLost: false, locked: passed.locked };
    }

    if (passed.by === "earlier_write") {
      return await finish(passed.found.personId);
    }

    const answer =
      passed.by === "protection"
        ? ({ outcome: "refused", code: "changed_since_check" } as const)
        : passed.answer;

    if (answer.outcome === "refused") {
      return {
        outcome: { row: ordinal, reasonCode: answer.code },
        isLost: false,
      };
    }

    return answer.outcome === "authority_lost"
      ? { outcome: undefined, isLost: true }
      : await finish(answer.personId);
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

        const { ordinal } = row;
        const identity = planIdentity(importId, chunk.plan_revision, ordinal);
        const question = { actingPerson, importId };

        const write = {
          actingPerson,
          identity,
          origin: { kind: "import", importId, row: ordinal },
        } as const;

        const known = mayBeWritten(chunk, writing)
          ? await writtenAmong(owners, question, [
              ...(row.planned === "new"
                ? [personIdentity(importId, ordinal)]
                : []),
              ...matchedIdentities(chunk.use, identity),
            ])
          : NOTHING_KNOWN;

        const reasonCode =
          isProtected && known.size === 0
            ? "changed_since_check"
            : whyNotWritten(chunk, row, known, identity);

        if (reasonCode !== undefined) {
          return {
            outcome:
              row.planned === "new"
                ? { row: ordinal, reasonCode }
                : { row: ordinal, matched: "not_filled_in", reasonCode },
            isLost: false,
          };
        }

        const prepared = async () => ({
          binding:
            sourceId === undefined
              ? undefined
              : await bindingOf(facts, actingPerson, source, sourceId),
          separateFrom,
        });

        if (row.planned === "new") {
          return await addPerson(owners, chunk, row, write, known, prepared);
        }

        const { binding } = await prepared();

        return await fillInRow(
          owners,
          createWriteGate(owners, question, known, isProtected),
          known,
          { ...write, binding, chosen },
          chunk,
          row,
        );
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

        const { outcome, isLost, locked } = await addRow(
          facts,
          actingPerson,
          chunk,
          row,
        );

        if (outcome !== undefined) {
          outcomes.push(outcome);
        }

        if (isLost || locked !== undefined) {
          return { outcomes, isLost, locked, failure: undefined };
        }
      }
    } catch (error) {
      return {
        outcomes,
        isLost: false,
        locked: undefined,
        failure: { error },
      };
    }

    return {
      outcomes,
      isLost: false,
      locked: undefined,
      failure: undefined,
    };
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
    checkAgain: () => Promise<Boundary>,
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
        : await whyOutOfDate(ports, job.actingPerson, job.waiting);
    });

    if (code === "file_being_checked") {
      return PAUSED;
    }

    if (code !== undefined) {
      return await stopWith(checked, code, true);
    }

    const boundary = await checkAgain();

    if (!boundary.proceed) {
      return boundary;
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
        people:
          row.planned === "new"
            ? separateFrom
            : [row.record_id, ...(row.fitted_record_ids ?? [])],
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
                      identity: `${personIdentity(facts.importId, added.row)}/duplicate`,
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

      const checkPermissionAndPause = async (): Promise<Boundary> => {
        if (isWaiting && (await switchPause(ref.tenantId))) {
          return PAUSED;
        }

        const boundary = await carrier.boundaryCheck(ref, client);

        if ("reason" in boundary && boundary.reason === "authority_lost") {
          const stopped = await stopWith(checked, boundary.reason, isWaiting);

          return "paused" in stopped ? stopped : boundary;
        }

        return boundary;
      };

      const boundary = await checkPermissionAndPause();

      return boundary.proceed && isWaiting
        ? ((await whyNotStarted(checked, owners, checkPermissionAndPause)) ??
            boundary)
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
      const lost = {
        stopped: "authority_lost" as const,
        actorId: actingPerson.personId,
      };

      const facts = factsOf(work, actingPerson);
      const outcomes: RowOutcome[] = [];
      let ended: readonly string[] = [];
      let isFinished = false;
      let rowCount = 0;

      do {
        const chunk = await usable(
          work,
          await runImportsStep(facts, records.readRows, telemetry),
        );

        if (chunk === "authority_lost") {
          return lost;
        }

        const { left_out_fields: leftOut, row_count: count } = chunk;
        rowCount = count;

        if (ended.some((field) => !leftOut.includes(field))) {
          throw new Error("unexpected_failure");
        }

        const rows = await readSourcesOf(
          work,
          actingPerson,
          records,
          chunk.rows,
        );

        if (rows === "authority_lost") {
          return lost;
        }

        const written = await addRows(work, actingPerson, chunk, rows);
        outcomes.push(...written.outcomes);

        const locked = written.locked ?? [];

        if (
          locked.length > 0 ||
          written.outcomes.length > 0 ||
          written.isLost
        ) {
          const recorded = await usable(
            work,
            await runImportsStep(
              facts,
              async () =>
                locked.length > 0
                  ? await records.recordLostFields(locked, written.outcomes)
                  : await records.recordOutcomes(written.outcomes),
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
            rowCount: written.outcomes.length,
            changedCount:
              written.outcomes.length - countsOf(written.outcomes).notAdded,
          });
        }

        if (written.failure !== undefined) {
          throw written.failure.error;
        }

        if (written.isLost) {
          await records.stop(lost.stopped);

          return lost;
        }

        ended = locked;
      } while (ended.length > 0);

      const counts = countsOf(outcomes);

      if (!isFinished && work.offset + work.chunkSize < rowCount) {
        return { result: counts, hasNext: true };
      }

      const filed = await fileDuplicates(work, actingPerson, records);

      return {
        result: counts,
        hasNext: filed !== "authority_lost" && filed.more,
      };
    }),
  };
}
