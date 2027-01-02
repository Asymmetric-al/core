import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError, RetryAfterError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import { canReplace } from "./column-modes";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { whyNotWritten, whyUnfinished } from "./field-rights";
import { protectionAmong } from "./hold-rule";
import type { ProtectionOwners } from "./hold-rule";
import { openCleanFile } from "./import-files";
import {
  duplicateAnswers,
  giveUpImport,
  openImportChunk,
  readImportJob,
  readImportProfile,
  readImportState,
  startWaitingImport,
  stopImport,
} from "./import-job-records";
import type {
  ChunkCounts,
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
  PeopleField,
} from "./import-owners";
import { LIVE_IMPORT_SOURCES, openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { planRefusal } from "./plan-currency";
import { lookUpRows } from "./row-look-up";
import { fillInRow, finishAddedRow, isResult, isWritten } from "./row-writer";
import type { FillInOwners, WrittenRow } from "./row-writer";
import {
  sharedAddressOf,
  matchedIdentities,
  ownPortWrites,
  personIdentity,
  personValues,
  planIdentity,
  sourceFieldsOf,
} from "./row-writes";
import { checkTarget, jobSwitchReader, NO_SWITCH_PAUSE } from "./switch-state";
import type { SwitchPause } from "./switch-state";
import { createTelemetry, identifier, signalImportFailure } from "./telemetry";
import type { Identifier, SafeFacts, TelemetryPorts } from "./telemetry";
import {
  createWriteGate,
  leftOutOnAdd,
  reviewedReplacements,
  writtenAmong,
} from "./write-gate";
import type { GateOwners, KnownWrites } from "./write-gate";

export interface PeopleImportJobPorts {
  readonly owners?:
    | (FillInOwners &
        Pick<
          ImportOwners,
          | "addPerson"
          | "custody"
          | "fileDuplicates"
          | "peopleFields"
          | "writesOf"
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

type Part = Awaited<ReturnType<ImportJob["processChunk"]>>;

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
  readonly sharedAddress: ImportedPerson["sharedAddress"];
  readonly repeats: { row: number; came_in: boolean } | null | undefined;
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
  z.object({
    outcome: z.literal("added"),
    personId: z.guid(),
    leftOut: leftOutOnAdd,
  }),
  z.object({
    outcome: z.literal("refused"),
    code: z.enum(PERSON_REFUSALS).catch("changed_since_check"),
  }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const mayHaveSaved = (
  { lost_fields: lost, resuming = false }: ImportChunkRows,
  { row, isProtected }: RowToWrite,
) =>
  isProtected
    ? resuming && row.planned !== "new"
    : [
        ...row.withheld,
        ...(row.planned === "new" ? [] : row.withheld_changes),
      ].some((field) => lost.includes(field));

const factsOf = (work: ActingWork, { personId }: AccessSubject) =>
  ({
    tenantId: identifier(work.tenantId),
    importId: identifier(work.subject.id),
    requestId: identifier(work.dispatchRequestId),
    actorId: personId,
    planRevision: work.planRevision,
    chunk: work.chunk,
  }) satisfies SafeFacts;

type Closed = "authority_lost" | "ended" | "paused";

const isClosed = (answer: unknown): answer is Closed =>
  answer === "authority_lost" || answer === "ended" || answer === "paused";

const closedPart = (
  answer: Closed,
  { personId: actorId }: AccessSubject,
): Part =>
  answer === "paused"
    ? { paused: true }
    : { stopped: answer === "ended" ? "import_ended" : answer, actorId };

const nothingFiled = (answer: Closed) =>
  answer === "paused" ? answer : { more: false };

const isSaved = (outcome: RowOutcome) =>
  "addedRecordId" in outcome ||
  ("matched" in outcome &&
    (outcome.matched === "filled_in" ||
      (outcome.matched === "kept" && outcome.savedWithKept)));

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

const ENDED_BY_ROWS: ReadonlySet<string> = new Set(["done", "needs_attention"]);

function resultOf({
  added,
  not_added: refused,
  filled_in: filledIn,
  not_filled_in: notFilledIn,
  kept,
}: ChunkCounts) {
  const counts = { added, notAdded: refused + notFilledIn };

  return filledIn + notFilledIn + kept > 0
    ? { ...counts, filledIn, kept }
    : counts;
}

function progressOf({
  added,
  filled_in: filledIn,
  kept,
  ...refused
}: ChunkCounts) {
  const changedCount = added + filledIn + kept;

  return {
    rowCount: changedCount + refused.not_added + refused.not_filled_in,
    changedCount,
  };
}

export const bindingOf = async (
  importId: Identifier,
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

export function reviewedChanges({
  rows,
  use,
  clears_confirmed: confirmed,
}: ImportChunkRows) {
  const chosen = new Set(use.replace);
  const cleared = new Set(use.clear);
  const clearing = new Set<string>();

  for (const row of rows) {
    if (row.planned === "new") {
      continue;
    }

    for (const change of row.changes) {
      if (change.kept || (!change.replaces && !change.clears)) {
        continue;
      }

      const { field, clears } = change;
      const values = row.effects.filter((effect) => effect.field === field);

      const isAsAsked = clears
        ? cleared.has(field) &&
          !change.replaces &&
          (confirmed[field]?.values ?? 0) > 0 &&
          values.length === 0
        : chosen.has(field) &&
          values.length === 1 &&
          Boolean(values[0]?.value.trim());

      if (
        !isAsAsked ||
        row.withheld.includes(field) ||
        row.changes.filter((item) => item.field === field).length !== 1
      ) {
        return null;
      }

      if (clears) {
        clearing.add(field);
      }
    }
  }

  return { chosen, cleared, clearing };
}

export function validReplacements(
  use: ImportChunkRows["use"],
  fields: readonly PeopleField[],
  chosen: ReadonlySet<string>,
) {
  for (const key of chosen) {
    const field = fields.find((entry) => entry.key === key);
    const planned = use.fields.find((entry) => entry.key === key);

    if (
      !field ||
      !canReplace(field) ||
      field.kind !== planned?.kind ||
      planned.partOf !== undefined
    ) {
      return false;
    }
  }

  return true;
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
    readAuthority: async (ref, client) => {
      const job = await readImportJob(client, ref);

      return job === "ended" ? "authority_lost" : job;
    },
    openRecords: openImportChunk,
    access,
    telemetry,
  });

  const reports = createTelemetry(telemetry);

  const addPerson = async (
    ports: NonNullable<typeof owners>,
    chunk: ImportChunkRows,
    row: ChunkRow,
    write: ImportWrite & Pick<ImportedPerson, "sharedAddress">,
    known: KnownWrites,
    person: () => Promise<Pick<ImportedPerson, "binding" | "separateFrom">>,
  ): Promise<WrittenRow> => {
    const { actingPerson, origin } = write;
    const { ordinal, effects, household_rows: householdRows } = row;
    const identity = personIdentity(origin.importId, ordinal);
    const question = { actingPerson, importId: origin.importId };

    const finish = async (added: Parameters<typeof finishAddedRow>[5]) => {
      if (
        write.sharedAddress &&
        write.sharedAddress.keeps ===
          (added.leftOut?.includes("email") === true)
      ) {
        throw new Error("unexpected_failure");
      }

      return await finishAddedRow(
        ports,
        createWriteGate(ports, question, known, false),
        write,
        chunk,
        row,
        added,
      );
    };

    const earlier = known.get(identity);

    if (earlier !== undefined) {
      return await finish(earlier);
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
            ...write,
            identity,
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
      return await finish(passed.found);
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
      : await finish(answer);
  };

  const addRow = async (
    work: ActingWork,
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
          ...(writing.sharedAddress && {
            sharedAddress: writing.sharedAddress,
          }),
          fence: {
            dispatchRequestId: work.dispatchRequestId,
            fencingToken: work.fencingToken,
            planRevision: work.planRevision,
          },
          actingPerson,
          identity,
          origin: { kind: "import", importId, row: ordinal },
        } as const;

        const reviewed = reviewedReplacements(chunk, row, identity);

        const known = mayHaveSaved(chunk, writing)
          ? await writtenAmong(
              owners,
              question,
              [
                ...(row.planned === "new"
                  ? [personIdentity(importId, ordinal)]
                  : []),
                ...matchedIdentities(chunk.use, identity),
              ],
              reviewed,
            )
          : NOTHING_KNOWN;

        const changed = [...known.values()].some(({ did }) =>
          did.some((result) => isResult(result) && isWritten(result)),
        );

        const afterProtection =
          changed && row.planned !== "new"
            ? whyUnfinished(chunk, row, known, identity)
            : "changed_since_check";

        const reasonCode = isProtected
          ? afterProtection
          : whyNotWritten(chunk, row, known, identity);

        if (reasonCode !== undefined) {
          return {
            outcome:
              row.planned === "new"
                ? { row: ordinal, reasonCode }
                : {
                    row: ordinal,
                    matched: "not_filled_in",
                    changed,
                    reasonCode,
                  },
            isLost: false,
          };
        }

        const prepared = async () => ({
          binding:
            sourceId === undefined
              ? undefined
              : await bindingOf(facts.importId, actingPerson, source, sourceId),
          separateFrom,
        });

        if (row.planned === "new") {
          return await addPerson(owners, chunk, row, write, known, prepared);
        }

        const { binding } = await prepared();

        return await fillInRow(
          owners,
          createWriteGate(owners, question, known, isProtected, reviewed),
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

    const outcomes = chunk.omitted.map(
      ({ ordinal: row, planned }): RowOutcome =>
        planned === "new"
          ? { row, reasonCode: "changed_since_check" }
          : {
              row,
              matched: "not_filled_in",
              changed: false,
              reasonCode: "changed_since_check",
            },
    );

    const cameIn = new Set<number>();
    const renewAfter = (work.leaseSeconds * 1000) / 2;
    let renewedAt = Date.now();

    try {
      for (const row of rows) {
        if (Date.now() - renewedAt >= renewAfter) {
          await work.renew();
          renewedAt = Date.now();
        }

        const repeat = row.repeats;

        if (
          row.row.planned === "new" &&
          repeat &&
          (repeat.came_in || cameIn.has(repeat.row))
        ) {
          outcomes.push({
            row: row.row.ordinal,
            reasonCode: "same_person_in_file",
          });
          cameIn.add(row.row.ordinal);
          continue;
        }

        const { outcome, isLost, locked } = await addRow(
          work,
          facts,
          actingPerson,
          chunk,
          row,
        );

        if (isLost) {
          if (outcome !== undefined) {
            outcomes.push(outcome);
          }

          return { outcomes, stop: "authority_lost" as const };
        }

        if (locked !== undefined) {
          return { outcomes, locked };
        }

        if (outcome === undefined) {
          throw new Error("unexpected_failure");
        }

        if (chunk.is_replay && !isSaved(outcome)) {
          const prior = await runImportsStep(
            facts,
            async () => {
              if (owners === undefined) {
                throw new Error("people_import_not_ready");
              }

              return await lookUpRows(owners, actingPerson, facts.importId, {
                ...chunk,
                rows: [row.row],
              });
            },
            telemetry,
          );

          if (
            !prior.isSure ||
            (prior.partRows > 0 &&
              outcome.reasonCode !== "row_unfinished" &&
              outcome.reasonCode !== "restriction_partly_saved")
          ) {
            return { outcomes, stop: "write_not_confirmed" as const };
          }

          outcomes.push(prior.outcomes[0] ?? outcome);
        } else {
          outcomes.push(outcome);
        }

        const saved = outcomes.at(-1);

        if (saved && "addedRecordId" in saved) {
          cameIn.add(saved.row);

          if (repeat) {
            cameIn.add(repeat.row);
          }
        }
      }
    } catch (error) {
      return { outcomes, failure: { error } };
    }

    return { outcomes };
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

    const answer = await step(
      checked,
      async () => await stopImport(client, ref, code, isStartCheck),
    );

    if (answer === "stopping" || answer === "filing") {
      return await carrier.boundaryCheck(ref, client);
    }

    return answer === "stopped" ? refusedFor(code) : PAUSED;
  };

  const whyNotStarted = async (
    checked: Checked,
    ports: NonNullable<typeof owners>,
    checkAgain: () => Promise<Boundary>,
  ): Promise<Boundary | undefined> => {
    const [ref, client] = checked;

    const code = await step(checked, async () => {
      const job = await readImportJob(client, ref);

      if (
        job === "authority_lost" ||
        job === "paused" ||
        job === "organization_suspended"
      ) {
        return job;
      }

      if (job === "ended") {
        return "import_ended";
      }

      if (job?.waiting?.isOutOfDate === true) {
        return "check_out_of_date";
      }

      return job?.waiting === undefined
        ? undefined
        : await whyOutOfDate(ports, job.actingPerson, job.waiting);
    });

    if (code === "file_being_checked" || code === "paused") {
      return PAUSED;
    }

    if (code === "organization_suspended") {
      return refusedFor(code);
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

    if (
      answer === "paused" ||
      answer === "not_switched_on" ||
      answer === "other_import_running"
    ) {
      return PAUSED;
    }

    if (answer === "ended") {
      return refusedFor("import_ended");
    }

    return refusedFor(
      answer === "lease_lost" || answer === "refused"
        ? "job_request_refused"
        : answer,
    );
  };

  const checkValueChanges = async (
    facts: ReturnType<typeof factsOf>,
    actingPerson: AccessSubject,
    chunk: ImportChunkRows,
  ) => {
    const changes = reviewedChanges(chunk);

    if (!changes) {
      throw new NonRetriableError("job_request_refused");
    }

    const { chosen, cleared, clearing } = changes;

    if (chosen.size === 0 && cleared.size === 0) {
      return "intact";
    }

    const { authority } = await carrier.checkAuthority(facts.tenantId, {
      actingPerson,
      needs: [
        { key: "imports.run" },
        ...(chosen.size > 0
          ? [{ key: "imports.replace_values" } as const]
          : []),
        ...(cleared.size > 0 ? [{ key: "imports.clear_values" } as const] : []),
      ],
    });

    if (authority === "unknown") {
      throw new RetryAfterError("workflow_chunk_paused", 30_000);
    }

    if (authority === "lost" || owners === undefined) {
      return "lost";
    }

    const { fields } = await runImportsStep(
      facts,
      async () => await owners.peopleFields(actingPerson),
      telemetry,
    );

    if (!validReplacements(chunk.use, fields, chosen)) {
      throw new NonRetriableError("job_request_refused");
    }

    for (const key of clearing) {
      const field = fields.find((entry) => entry.key === key);

      if (!field || !canReplace(field) || field.required) {
        throw new NonRetriableError("job_request_refused");
      }
    }

    return "intact";
  };

  const readSourcesOf = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
    { rows, use }: ImportChunkRows,
  ): Promise<readonly RowToWrite[] | Closed> => {
    if (rows.length === 0) {
      return [];
    }

    const facts = factsOf(work, actingPerson);

    const found = await usable(
      work,
      await runImportsStep(facts, records.readSources, telemetry),
    );

    if (isClosed(found)) {
      return found;
    }

    const source = found.source && openSource(sources, found.source);
    const known = new Map(found.rows.map((each) => [each.row, each]));

    const asked = rows.map((row) => {
      const its = known.get(row.ordinal);

      const sourceOmitted = use.fields.some(
        ({ key, kind }) => kind === "source_id" && row.withheld.includes(key),
      );

      if (
        its === undefined ||
        (row.has_source_id && !sourceOmitted) !== (its.source_id !== null)
      ) {
        throw new Error("unexpected_failure");
      }

      const separateFrom = its.separate_from ?? [];

      return {
        row,
        source,
        sourceId: its.source_id ?? undefined,
        chosen: its.chosen,
        repeats: its.repeats,
        sharedAddress: sharedAddressOf(facts.importId, its.address),
        separateFrom,
        people:
          row.planned === "new"
            ? separateFrom
            : [row.record_id, ...(row.fitted_record_ids ?? [])],
      };
    });

    const candidates = [...new Set(asked.flatMap(({ people }) => people))];

    const protection = await runImportsStep(
      facts,
      async () => {
        if (owners === undefined) {
          throw new Error("people_import_not_ready");
        }

        return await protectionAmong(owners, actingPerson, candidates);
      },
      telemetry,
    );

    if (!candidates.every(protection.isSeen)) {
      return "authority_lost";
    }

    if (candidates.length > 0) {
      await work.renew();
    }

    return asked.map(({ people, ...writing }) => ({
      ...writing,
      isProtected: people.some((id) => protection.isProtected(id)),
    }));
  };

  const fileDuplicates = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
  ): Promise<{ readonly more: boolean } | "paused"> => {
    const facts = factsOf(work, actingPerson);

    const unfiled = await usable(
      work,
      await runImportsStep(facts, records.readUnfiled, telemetry),
    );

    if (isClosed(unfiled)) {
      return nothingFiled(unfiled);
    }

    if (unfiled.rows.length === 0) {
      return unfiled;
    }

    const { authority } = await carrier.checkAuthority(work.tenantId, {
      actingPerson,
      needs: [{ key: "imports.run" }],
    });

    if (authority === "lost") {
      const stopped = await usable(
        work,
        await runImportsStep(
          facts,
          async () => await records.stop("authority_lost"),
          telemetry,
        ),
      );

      return isClosed(stopped) ? nothingFiled(stopped) : { more: false };
    }

    if (authority === "unknown") {
      throw new Error("temporarily_unavailable");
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

    return isClosed(recorded) ? nothingFiled(recorded) : unfiled;
  };

  const recordRows = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
    outcomes: readonly RowOutcome[],
    locked: readonly string[] = [],
  ) => {
    const facts = factsOf(work, actingPerson);

    const recorded = await usable(
      work,
      await runImportsStep(
        facts,
        async () =>
          locked.length > 0
            ? await records.recordLostFields(locked, outcomes)
            : await records.recordOutcomes(outcomes),
        telemetry,
      ),
    );

    if (isClosed(recorded)) {
      return recorded;
    }

    if (outcomes.length > 0) {
      reports.log("progress_recorded", {
        ...facts,
        stage: recorded.status,
        ...progressOf(recorded.chunk_counts),
      });
    }

    return recorded;
  };

  const finish = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
    counts: ChunkCounts,
  ): Promise<Part> => {
    const filed = await fileDuplicates(work, actingPerson, records);

    return filed === "paused"
      ? { paused: true }
      : { result: resultOf(counts), hasNext: filed.more };
  };

  const finishEnded = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
  ): Promise<Part> => {
    const recorded = await recordRows(work, actingPerson, records, []);

    return isClosed(recorded)
      ? closedPart(recorded, actingPerson)
      : await finish(work, actingPerson, records, recorded.chunk_counts);
  };

  const finishStop = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
  ): Promise<Part> => {
    const facts = factsOf(work, actingPerson);

    const chunk = await usable(
      work,
      await runImportsStep(facts, records.readRows, telemetry),
    );

    if (isClosed(chunk)) {
      return closedPart(chunk, actingPerson);
    }

    const { outcomes, ...found } = await runImportsStep(
      facts,
      async () => {
        if (owners === undefined || !chunk.is_stopping || chunk.use === null) {
          throw new Error("unexpected_failure");
        }

        return await lookUpRows(owners, actingPerson, facts.importId, chunk);
      },
      telemetry,
    );

    if (outcomes.length > 0) {
      const recorded = await recordRows(work, actingPerson, records, outcomes);

      if (!isClosed(recorded) && ENDED_BY_ROWS.has(recorded.status)) {
        return await finish(work, actingPerson, records, recorded.chunk_counts);
      }
    }

    const settled = await usable(
      work,
      await runImportsStep(
        facts,
        async () => await records.settle(found),
        telemetry,
      ),
    );

    if (isClosed(settled)) {
      return closedPart(settled, actingPerson);
    }

    signalImportFailure(
      telemetry,
      work.tenantId,
      work.subject.id,
      settled.reason,
    );

    return settled.is_filing
      ? await finishEnded(work, actingPerson, records)
      : {
          stopped: settled.reason ?? "import_ended",
          actorId: actingPerson.personId,
        };
  };

  const stopNow = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ImportChunkRecords,
    code: "authority_lost" | "write_not_confirmed",
    outcomes: readonly RowOutcome[] = [],
  ): Promise<Part> => {
    const answer = await usable(
      work,
      await runImportsStep(
        factsOf(work, actingPerson),
        async () => await records.stop(code),
        telemetry,
      ),
    );

    if (answer === "paused") {
      return closedPart(answer, actingPerson);
    }

    if (!isClosed(answer) && answer.outcome === "stopped") {
      signalImportFailure(telemetry, work.tenantId, work.subject.id, code);
    }

    if (isClosed(answer) || answer.outcome !== "stopping") {
      return { stopped: code, actorId: actingPerson.personId };
    }

    const saved = outcomes.filter(isSaved);

    if (saved.length > 0) {
      const recorded = await recordRows(work, actingPerson, records, saved);

      if (isClosed(recorded)) {
        return closedPart(recorded, actingPerson);
      }

      if (ENDED_BY_ROWS.has(recorded.status)) {
        return await finish(work, actingPerson, records, recorded.chunk_counts);
      }
    }

    return await finishStop(work, actingPerson, records);
  };

  return {
    subjectType: "import",
    mismatchReason: carrier.mismatchReason,
    sendsWaiting: true,

    onGivenUp: async (ref, client, heldToken) => {
      const failure = await giveUpImport(client, ref, heldToken);

      if (failure !== undefined) {
        signalImportFailure(
          telemetry,
          ref.tenantId,
          failure.import_id,
          failure.code,
        );
      }
    },

    boundaryCheck: async (ref, client) => {
      if (owners === undefined) {
        return PAUSED;
      }

      const checked: Checked = [ref, client];

      const state = await step(
        checked,
        async () => await readImportState(client, ref),
      );

      if (state === "ended") {
        return refusedFor("import_ended");
      }

      if (state === "stopping" || state === "filing") {
        const boundary = await carrier.boundaryCheck(ref, client);

        if (
          state === "filing" &&
          "reason" in boundary &&
          boundary.reason === "authority_lost"
        ) {
          await step(
            checked,
            async () => await stopImport(client, ref, "authority_lost"),
          );
        }

        return boundary;
      }

      const isWaiting = state === "waiting";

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

          return "paused" in stopped || stopped.proceed ? stopped : boundary;
        }

        return boundary;
      };

      const boundary = await checkPermissionAndPause();

      return boundary.proceed && isWaiting
        ? ((await whyNotStarted(checked, owners, checkPermissionAndPause)) ??
            boundary)
        : boundary;
    },

    limits: async (ref, client) => {
      const limits = await runImportsStep(
        {
          tenantId: identifier(ref.tenantId),
          requestId: identifier(ref.dispatchRequestId),
        },
        async () => {
          const profile = await readImportProfile(client, ref);

          if (profile === "paused") {
            return PAUSED;
          }

          if (profile === undefined) {
            throw new NonRetriableError("job_request_refused");
          }

          const { chunkRows, leaseSeconds } = importProfiles.exact(
            profile.id,
            profile.version,
          );

          return { chunkSize: chunkRows, leaseSeconds };
        },
        telemetry,
      );

      if ("paused" in limits) {
        throw new RetryAfterError("workflow_chunk_paused", 30_000);
      }

      return limits;
    },

    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const acting = [work, actingPerson, records] as const;
      const facts = factsOf(work, actingPerson);
      let ended: readonly string[] = [];
      let checkedReceipts = false;

      for (;;) {
        const chunk = await usable(
          work,
          await runImportsStep(facts, records.readRows, telemetry),
        );

        if (isClosed(chunk)) {
          return closedPart(chunk, actingPerson);
        }

        if (chunk.is_filing) {
          return await finishEnded(...acting);
        }

        if (chunk.is_stopping) {
          return await finishStop(...acting);
        }

        if (ended.some((field) => !chunk.left_out_fields.includes(field))) {
          throw new Error("unexpected_failure");
        }

        if (chunk.resuming && chunk.is_replay && !checkedReceipts) {
          const prior = await runImportsStep(
            facts,
            async () => {
              if (!owners) {
                throw new Error("unexpected_failure");
              }

              return await lookUpRows(
                owners,
                actingPerson,
                facts.importId,
                chunk,
              );
            },
            telemetry,
          );

          if (!prior.isSure) {
            return await stopNow(
              ...acting,
              "write_not_confirmed",
              prior.outcomes,
            );
          }

          checkedReceipts = true;

          if (prior.outcomes.length > 0) {
            const saved = await recordRows(...acting, prior.outcomes);

            if (isClosed(saved)) {
              return closedPart(saved, actingPerson);
            }

            if (ENDED_BY_ROWS.has(saved.status)) {
              return await finish(...acting, saved.chunk_counts);
            }

            continue;
          }
        }

        if ((await checkValueChanges(facts, actingPerson, chunk)) === "lost") {
          return await stopNow(...acting, "authority_lost");
        }

        const rows = await readSourcesOf(...acting, chunk);

        if (rows === "authority_lost") {
          return await stopNow(...acting, rows);
        }

        if (rows === "ended" || rows === "paused") {
          return closedPart(rows, actingPerson);
        }

        const { outcomes, stop, failure, locked } = await addRows(
          work,
          actingPerson,
          chunk,
          rows,
        );

        if (stop !== undefined) {
          return await stopNow(...acting, stop, outcomes);
        }

        if (failure !== undefined && outcomes.length === 0) {
          throw failure.error;
        }

        const recorded = await recordRows(...acting, outcomes, locked);

        if (failure !== undefined) {
          throw failure.error;
        }

        if (isClosed(recorded)) {
          return closedPart(recorded, actingPerson);
        }

        if (recorded.status === "stopping") {
          return await finishStop(...acting);
        }

        if (
          locked === undefined ||
          locked.length === 0 ||
          recorded.status !== "importing"
        ) {
          return recorded.status === "importing" &&
            (chunk.row_offset ?? work.offset) + work.chunkSize < chunk.row_count
            ? { result: resultOf(recorded.chunk_counts), hasNext: true }
            : await finish(...acting, recorded.chunk_counts);
        }

        if (locked.every((field) => chunk.left_out_fields.includes(field))) {
          throw new Error("unexpected_failure");
        }

        ended = locked;
      }
    }),
  };
}
