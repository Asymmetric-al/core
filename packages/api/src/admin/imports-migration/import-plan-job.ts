import { createHash } from "node:crypto";

import { optionVariant } from "@asym/lib/import/cells";
import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportPlanRow } from "@asym/lib/import/text";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob, JobAuthority } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import { risksRestriction } from "./column-labels";
import {
  chosenModes,
  clearedFields,
  columnsToRead,
  columnsToWrite,
  replacedFields,
  withModes,
} from "./column-modes";
import {
  columnUseOf,
  hasAddress,
  restrictionFor,
  restrictionKeys,
  unclearFlags,
} from "./column-use";
import type { ColumnUse } from "./column-use";
import { contentKey } from "./content-key";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { holdRows } from "./hold-rule";
import {
  openCleanFile,
  planFile,
  PROFILE,
  readerRefusal,
  reviewOf,
} from "./import-files";
import { createImportMatcher } from "./import-matcher";
import type { ImportMatch, MatchOwners } from "./import-matcher";
import {
  ADDRESS_CLAIMS,
  LIVE_IMPORT_OWNERS,
  MATCH_REASONS,
} from "./import-owners";
import type {
  ImportOwners,
  MatchAnswer,
  PersonToValidate,
  RecordVersion,
  ValidationAnswer,
} from "./import-owners";
import {
  effectsToMatch,
  openPlanChunk,
  readPlanJob,
  sourceIdOf,
  stopPlan,
} from "./import-plan-records";
import type {
  ChunkRow,
  FileRow,
  PlanChunkRecords,
  PlanSource,
  RecordedRow,
} from "./import-plan-records";
import { LIVE_IMPORT_SOURCES } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import { outcomeCode } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import {
  decidedByPerson,
  fittedBy,
  groupRow,
  hasBoundId,
  isWrittenAsNew,
  recordOf,
} from "./plan-groups";
import type { GroupedRow } from "./plan-groups";
import { changesToMake, restrictionsOf } from "./row-writes";
import { sourceFields } from "./source-names";
import type { KnownSource } from "./source-namespaces";
import { editedStoredPlan, storedPlan } from "./stored-plan";
import { checkTarget, jobSwitchReader } from "./switch-state";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export interface ImportPlanJobPorts {
  readonly owners?:
    | (MatchOwners &
        Pick<
          ImportOwners,
          "addressClaims" | "custody" | "peopleFields" | "validate"
        >)
    | undefined;
  readonly sources?: ImportSources;
  readonly match?: ImportMatch | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
}

type PlanOwners = NonNullable<ImportPlanJobPorts["owners"]>;

const STAGED_ROWS = 1000;

const recordSchema = z.object({
  id: z.guid(),
  revision: z.string().min(1),
});

const stoppedSchema = z.object({ stopped: outcomeCode });

const matchAnswers = z.array(
  z.discriminatedUnion("match", [
    z.object({ match: z.literal("none") }),
    z.object({
      match: z.literal("matched"),
      by: z.enum(["source_id", "owner_rule"]),
      record: recordSchema,
    }),
    z.object({
      match: z.literal("uncertain"),
      reason: z.enum(MATCH_REASONS),
      by: z.literal("source_id").optional(),
      record: recordSchema.optional(),
      fitted: z.array(recordSchema).optional(),
    }),
    z.object({ match: z.literal("left_out") }),
  ]),
);

const validationAnswers = z.array(
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("accepted"),
      existingRestrictions: z.array(z.string()).optional(),
      changes: z.array(
        z.discriminatedUnion("kept", [
          z.object({ field: z.string(), kept: z.literal(true) }),
          z.object({
            field: z.string(),
            kept: z.literal(false),
            replaces: z.literal(true).optional(),
            clears: z.literal(true).optional(),
            result: z.string(),
          }),
        ]),
      ),
      leftOut: z.tuple([z.literal("email")]).optional(),
    }),
    z.object({
      outcome: z.literal("refused"),
      fields: z.array(z.string()),
    }),
  ]),
);

const NOTHING_LEFT = { result: { rows: 0 }, hasNext: false };

const factsOf = (work: ActingWork, { personId }: AccessSubject) =>
  ({
    tenantId: identifier(work.tenantId),
    importId: identifier(work.subject.id),
    requestId: identifier(work.dispatchRequestId),
    actorId: personId,
    planRevision: work.planRevision,
    chunk: work.chunk,
  }) satisfies SafeFacts;

type Ended = "authority_lost" | "organization_suspended" | "replaced";

export const isOver = <Answer>(
  answer: Answer,
): answer is Extract<Answer, Ended> =>
  answer === "authority_lost" ||
  answer === "organization_suspended" ||
  answer === "replaced";

export const endedPart = (ended: Ended, { personId }: AccessSubject) =>
  ended === "replaced" ? NOTHING_LEFT : { stopped: ended, actorId: personId };

export async function usable<Answer>(
  work: ActingWork,
  answer: Answer | Ended | "lease_lost" | "refused",
): Promise<Answer | Ended> {
  if (answer === "lease_lost") {
    await work.renew();

    throw new Error("unexpected_failure");
  }

  if (answer === "refused") {
    throw new NonRetriableError("job_request_refused");
  }

  return answer;
}

export function leaseKeeper({ leaseSeconds, renew }: ActingWork) {
  const renewAfter = (leaseSeconds * 1000) / 2;
  let renewedAt = Date.now();

  return async () => {
    if (Date.now() - renewedAt >= renewAfter) {
      renewedAt = Date.now();
      await renew();
    }
  };
}

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const bringsServiceAddress = (
  use: ColumnUse,
  effects: Parameters<typeof hasAddress>[1],
) => use.fromAddressService && hasAddress(use, effects);

const inOrder = <Answer>(
  people: readonly { readonly row: number }[],
  answers: readonly Answer[],
): ReadonlyMap<number, Answer> => {
  if (answers.length !== people.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    people.flatMap(({ row }, index) => {
      const answer = answers[index];

      return answer === undefined ? [] : [[row, answer] as const];
    }),
  );
};

const valuesOf = (effects: ChunkRow["effects"]) =>
  effects.map(({ column: _, ...value }) => value);

const marksAsAsked = (
  { values, replace = [], clear = [] }: PersonToValidate,
  answer: ValidationAnswer,
) =>
  answer.outcome === "refused" ||
  answer.changes.every((change) => {
    const isSame = ({ field }: { readonly field: string }) =>
      field === change.field;

    const isAlone = answer.changes.filter(isSame).length === 1;

    if (clear.includes(change.field) || (!change.kept && change.clears)) {
      return (
        !change.kept &&
        change.clears === true &&
        change.replaces === undefined &&
        change.result === "" &&
        clear.includes(change.field) &&
        isAlone &&
        !values.some(isSame)
      );
    }

    return (
      change.kept ||
      change.replaces === undefined ||
      (replace.includes(change.field) &&
        isAlone &&
        values.filter((each) => isSame(each) && each.value.trim() !== "")
          .length === 1)
    );
  });

interface ChunkToGroup {
  readonly source: PlanSource;
  readonly namespace: KnownSource | undefined;
  readonly rows: readonly ChunkRow[];
}

async function groupRows(
  owners: PlanOwners,
  matcher: { readonly match: ImportMatch },
  question: { readonly actingPerson: AccessSubject; readonly importId: string },
  { source, namespace, rows }: ChunkToGroup,
  keep: () => Promise<void>,
): Promise<readonly RecordedRow[] | { readonly stopped: OutcomeCode }> {
  if (rows.length === 0) {
    return [];
  }

  const answers = await matcher.match({
    ...question,
    source: namespace,
    people: rows.map((staged) => ({
      row: staged.row,
      sourceId: sourceIdOf(staged),
      values: valuesOf(effectsToMatch(staged)),
    })),
  });

  const stopped = stoppedSchema.safeParse(answers).data;

  if (stopped !== undefined) {
    return stopped;
  }

  const matches: ReadonlyMap<number, MatchAnswer> = inOrder(
    rows,
    matchAnswers.parse(answers),
  );

  await keep();

  const found = rows.flatMap((staged) => {
    const match = matches.get(staged.row);

    return match === undefined ? [] : [{ staged, match }];
  });

  const held = await holdRows(
    owners,
    { ...question, source },
    found.flatMap(({ staged: { row }, match }) => {
      const record = recordOf(match);

      return record === undefined ? [] : [{ row, record }];
    }),
  );

  await keep();

  const free = found.filter(({ staged }) => !held.has(staged.row));

  const validated = async (
    people: readonly PersonToValidate[],
  ): Promise<ReadonlyMap<number, ValidationAnswer>> => {
    const checked = inOrder(
      people,
      people.length === 0
        ? []
        : validationAnswers.parse(
            await owners.validate({ ...question, people }),
          ),
    );

    for (const person of people) {
      const answer = checked.get(person.row);

      if (answer !== undefined && !marksAsAsked(person, answer)) {
        throw new Error("unexpected_failure");
      }
    }

    return checked;
  };

  const idFields = free.some(({ match }) => hasBoundId(match))
    ? sourceFields(await owners.peopleFields(question.actingPerson))
    : [];

  const mailboxMatchOf = (
    match: MatchAnswer,
  ): Pick<PersonToValidate, "emailMatch"> =>
    "by" in match && match.by === "source_id"
      ? {}
      : {
          emailMatch: {
            ids: fittedBy(match).map(({ id }) => id),
            marked:
              match.match === "uncertain" && match.reason === "shared_mailbox",
          },
        };

  const asNew = await validated(
    free.flatMap(({ staged, match }) =>
      isWrittenAsNew(match) && !hasBoundId(match)
        ? [
            {
              row: staged.row,
              values: valuesOf(staged.effects),
              separateFrom: fittedBy(match).map(({ id }) => id),
              ...mailboxMatchOf(match),
            },
          ]
        : [],
    ),
  );

  await keep();

  const { replace = [], clear = [] } = source.use;

  const candidates = free.map(({ staged, match }) => ({
    staged,
    records: fittedBy(match),
    emailMatch: mailboxMatchOf(match),
  }));

  const validations = new Map<
    number,
    { record: RecordVersion; answer: ValidationAnswer }[]
  >();

  for (let index = 0; ; index += 1) {
    const batch = candidates.flatMap(({ staged, records, emailMatch }) => {
      const record = records[index];

      return record === undefined
        ? []
        : [
            {
              row: staged.row,
              values: valuesOf(staged.effects),
              record,
              ...(replace.length > 0 && { replace }),
              ...(clear.length > 0 && { clear }),
              ...emailMatch,
            },
          ];
    });

    if (batch.length === 0) {
      break;
    }

    const checkedBatch = await validated(batch);

    for (const { row, record } of batch) {
      const answer = checkedBatch.get(row);

      if (answer === undefined) {
        throw new Error("unexpected_failure");
      }

      const checked = validations.get(row) ?? [];
      checked.push({ record, answer });
      validations.set(row, checked);
    }

    await keep();
  }

  const groupOf = (staged: ChunkRow, match: MatchAnswer): GroupedRow => {
    const unclear = unclearFlags(source.use, staged.effects);

    const checked = (
      answer: ValidationAnswer | undefined,
    ): ValidationAnswer | undefined => {
      if (answer === undefined || unclear.length === 0) {
        return answer;
      }

      return {
        outcome: "refused",
        fields:
          answer.outcome === "refused"
            ? [...answer.fields, ...unclear]
            : unclear,
      };
    };

    const toMake = (
      { effects, household_rows: householdRows }: ChunkRow,
      answer: ValidationAnswer | undefined,
    ): ValidationAnswer | undefined =>
      answer?.outcome === "accepted"
        ? {
            ...answer,
            changes: changesToMake(
              source.use,
              { effects, householdRows },
              answer.changes,
              answer.existingRestrictions,
            ),
          }
        : answer;

    const adding = checked(
      hasBoundId(match)
        ? { outcome: "refused", fields: idFields }
        : asNew.get(staged.row),
    );

    const possible = (validations.get(staged.row) ?? []).map(
      ({ record, answer }) =>
        groupRow(match.match === "uncertain" ? { ...match, record } : match, {
          asNew: adding,
          asMatch: toMake(staged, checked(answer)),
        }),
    );

    const group =
      possible.find(
        (item) => "matched" in item && item.matched !== undefined,
      ) ??
      possible[0] ??
      groupRow(match, { asNew: adding, asMatch: undefined });

    if (group.planned === "needs_decision" && possible.length > 1) {
      return {
        ...group,
        options: possible.flatMap((item) =>
          item.planned === "needs_decision" && item.matched
            ? [item.matched]
            : [],
        ),
      };
    }

    return bringsServiceAddress(source.use, staged.effects)
      ? decidedByPerson(group, "address_from_service")
      : group;
  };

  const evidence = new Map<number, readonly string[]>();

  if (owners.addressClaims && namespace) {
    const emails = new Set(
      source.use.fields.filter((f) => f.kind === "email").map((f) => f.key),
    );

    const people = free.flatMap(({ staged }) =>
      staged.source_id && staged.effects.some((e) => emails.has(e.field))
        ? [{ row: staged.row, sourceId: staged.source_id }]
        : [],
    );

    if (people.length > 0) {
      const reply = z
        .array(
          z.object({ row: z.int(), claims: z.array(z.enum(ADDRESS_CLAIMS)) }),
        )
        .safeParse(
          await owners.addressClaims({
            ...question,
            namespace: namespace.namespace,
            people,
          }),
        );

      if (!reply.success) {
        throw new Error("unexpected_failure");
      }

      for (const answer of reply.data) {
        if (
          !people.some((p) => p.row === answer.row) ||
          evidence.has(answer.row)
        ) {
          throw new Error("unexpected_failure");
        }

        evidence.set(
          answer.row,
          ADDRESS_CLAIMS.filter((c) => answer.claims.includes(c)),
        );
      }
    }
  }

  return found.map(({ staged, match }) => {
    const heldFor = held.has(staged.row) ? recordOf(match) : undefined;

    return {
      staged,
      claims: evidence.get(staged.row),
      group:
        heldFor === undefined
          ? groupOf(staged, match)
          : { planned: "held", heldFor },
    };
  });
}

async function* readEdits(
  work: ActingWork,
  records: PlanChunkRecords,
  keep: () => Promise<void>,
) {
  let row = 0;
  let column = 0;

  for (;;) {
    await keep();
    const page = await usable(work, await records.readEdits(row, column));

    if (isOver(page)) {
      throw new Error("check_out_of_date");
    }

    for (const cell of page.cells) {
      if (cell.row < row || (cell.row === row && cell.column <= column)) {
        throw new Error("unexpected_failure");
      }

      ({ row, column } = cell);
      yield cell;
    }

    if (page.cells.length < STAGED_ROWS) {
      return;
    }
  }
}

async function stageFile(
  owners: PlanOwners,
  work: ActingWork,
  actingPerson: AccessSubject,
  records: PlanChunkRecords,
  keep: () => Promise<void>,
): Promise<
  { readonly rows: number } | { readonly stopped: OutcomeCode } | Ended
> {
  const source = await usable(work, await records.readSource());

  if (isOver(source)) {
    return source;
  }

  const held = await usable(work, await records.readFile());

  if (isOver(held)) {
    return held;
  }

  if (held.id !== source.file_id) {
    return "replaced";
  }

  const catalog = await owners.peopleFields(actingPerson);
  const restrictions = restrictionKeys(catalog.fields);

  for (const column of source.mapping.columns) {
    const key = restrictionFor(column, restrictions);

    if (key !== undefined && (column.field !== key || !restrictions.has(key))) {
      return { stopped: "restriction_required" };
    }

    if (
      key !== undefined &&
      column.rules?.blankTokens?.some(risksRestriction)
    ) {
      return { stopped: "restriction_blank" };
    }
  }

  const { fields } = catalog;

  const columns = withModes(
    source.mapping.columns,
    source.column_modes ?? [],
    source.column_clears ?? [],
  );

  const modes = chosenModes(columns, fields);
  const replace = replacedFields(columns, fields);
  const clear = clearedFields(columns, fields);
  const written = columnUseOf(columnsToWrite(columns, fields), fields);

  if (written === undefined) {
    return { stopped: "address_source_needed" };
  }

  const use = {
    ...written,
    ...(replace.length > 0 && { replace }),
    ...(clear.length > 0 && { clear }),
  };

  const ignored = new Set(
    modes.flatMap(({ column, mode }) => (mode === "ignore" ? [column] : [])),
  );

  const file = await openCleanFile(owners, held, catalog.fields, keep);

  if ("outcome" in file) {
    return { stopped: file.code };
  }

  const original =
    source.edit_source === null
      ? undefined
      : editedStoredPlan(source.edit_source);

  const replacement =
    original !== undefined && original.sourceRef !== source.file_id;

  if (
    source.edit_source !== null &&
    (!original || (!replacement && original.sourceDigest !== file.digest))
  ) {
    return { stopped: "check_out_of_date" };
  }

  const planned = await planFile(
    file,
    source.mapping,
    reviewOf(
      {
        version: source.mapping.version,
        columns: columnsToRead(columns, fields),
      },
      catalog,
      source.option_choices,
    ),
    original ? () => readEdits(work, records, keep) : undefined,
    replacement,
  );

  if (file.isChanged()) {
    return { stopped: "file_not_safe" };
  }

  if (!planned.ok) {
    return {
      stopped:
        "isProtected" in planned
          ? "files_read_in_another_way"
          : readerRefusal(planned.code).code,
    };
  }

  const { plan, rows } = planned.value;

  await keep();

  const opened = await usable(
    work,
    await records.open(
      storedPlan(plan, source.decisions_from, use, modes, planned.hasEdits),
    ),
  );

  if (isOver(opened)) {
    return opened;
  }

  if (opened.outcome === "out_of_date") {
    return { stopped: "check_out_of_date" };
  }

  const idIn = (
    effects: ImportPlanRow["effects"],
    wanted: "household_id" | "source_id",
  ) => {
    const keys = new Set(
      fields.flatMap(({ key, kind }) => (kind === wanted ? [key] : [])),
    );

    return effects.find(({ field }) => keys.has(field))?.value.trim();
  };

  const optionFields = new Set(
    use.fields.flatMap(({ key, kind }) => (kind === "option" ? [key] : [])),
  );

  const fileRow = (content: ImportPlanRow): FileRow => {
    const effects = content.effects.filter(
      ({ column }) => !ignored.has(column),
    );

    const matching = content.effects.filter(({ column }) =>
      ignored.has(column),
    );

    const householdId = idIn(effects, "household_id");

    const groups = (content.file_cells ?? content.cells ?? []).flatMap(
      ({ column, field, value }) =>
        field !== null && optionFields.has(field)
          ? [[column, digestOf(optionVariant(value))] as const]
          : [],
    );

    return {
      content: { ...content, effects },
      matching:
        matching.length === 0
          ? undefined
          : { sourceId: idIn(matching, "source_id"), effects: matching },
      ...(groups.length > 0 && { optionGroups: Object.fromEntries(groups) }),
      contentKey: contentKey(content, use),
      fromAddressService: bringsServiceAddress(use, effects),
      restrictions: restrictionsOf(use, effects),
      sourceId: idIn(effects, "source_id"),
      householdKey:
        householdId === undefined ? undefined : digestOf(householdId),
    };
  };

  let position = 1;

  for await (const group of rows()) {
    if (!group.ok) {
      return { stopped: readerRefusal(group.code).code };
    }

    for (let from = 0; from < group.value.length; from += STAGED_ROWS) {
      const part = group.value.slice(from, from + STAGED_ROWS);
      await keep();

      const staged = await usable(
        work,
        await records.stage(position, part.map(fileRow)),
      );

      if (isOver(staged)) {
        return staged;
      }

      position += part.length;
    }
  }

  return file.isChanged()
    ? { stopped: "file_not_safe" }
    : { rows: plan.rowCount };
}

export function createImportPlanJob({
  owners = LIVE_IMPORT_OWNERS,
  sources = LIVE_IMPORT_SOURCES,
  match = owners && createImportMatcher({ owners, sources }),
  access,
  registry,
  telemetry,
}: ImportPlanJobPorts = {}): ImportJob {
  const authorities = async (
    client: Parameters<typeof readPlanJob>[0],
    ref: Parameters<typeof readPlanJob>[1],
  ): Promise<
    JobAuthority | "authority_lost" | "organization_suspended" | undefined
  > => {
    const job = await readPlanJob(client, ref);

    return job === "replaced" ? undefined : job;
  };

  const carrier = createActingPersonCarrier({
    readAuthority: async (ref, client) => await authorities(client, ref),
    openRecords: openPlanChunk,
    access,
    telemetry,
  });

  const reports = createTelemetry(telemetry);

  const boundaryFacts = (ref: {
    readonly tenantId: string;
    readonly dispatchRequestId: string;
  }) => ({
    tenantId: identifier(ref.tenantId),
    requestId: identifier(ref.dispatchRequestId),
  });

  return {
    subjectType: "import_plan",
    mismatchReason: carrier.mismatchReason,

    boundaryCheck: async (ref, client) => {
      const waiting = await runImportsStep(
        boundaryFacts(ref),
        async () => await readPlanJob(client, ref),
        telemetry,
      );

      if (waiting === "replaced") {
        return { proceed: false, reason: "changed_elsewhere" };
      }

      if (
        waiting === "authority_lost" ||
        waiting === "organization_suspended"
      ) {
        return { proceed: false, reason: waiting };
      }

      if (owners === undefined) {
        return { proceed: false, paused: true };
      }

      const kind = await checkTarget(
        jobSwitchReader(client, ref.dispatchRequestId),
        ref.tenantId,
        "people_import",
        registry,
      );

      const boundary =
        kind.on || kind.code === "switch_unreadable"
          ? undefined
          : ({ proceed: false, reason: kind.code } as const);

      if (boundary === undefined && !kind.on) {
        return { proceed: false, paused: true };
      }

      const answer = boundary ?? (await carrier.boundaryCheck(ref, client));

      if ("reason" in answer && answer.reason !== carrier.mismatchReason) {
        const { reason } = answer;

        await runImportsStep(
          boundaryFacts(ref),
          async () => await stopPlan(client, ref, reason),
          telemetry,
        );
      }

      return answer;
    },

    limits: async () => {
      const { chunkRows, leaseSeconds } = importProfiles.current(PROFILE);

      return await Promise.resolve({ chunkSize: chunkRows, leaseSeconds });
    },

    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const facts = factsOf(work, actingPerson);
      const keep = leaseKeeper(work);

      return await runImportsStep(
        facts,
        async () => {
          if (owners === undefined || match === undefined) {
            throw new Error("people_import_not_ready");
          }

          const finish = async (rows: number) => {
            const finished = await usable(work, await records.finish());

            if (isOver(finished)) {
              return endedPart(finished, actingPerson);
            }

            if (finished.outcome === "linking") {
              return { result: { rows }, hasNext: true };
            }

            if (finished.outcome === "too_many_rows_at_address") {
              const stopped = await usable(
                work,
                await records.stop("address_in_too_many_rows"),
              );

              return isOver(stopped)
                ? endedPart(stopped, actingPerson)
                : NOTHING_LEFT;
            }

            reports.log("stage_changed", {
              ...facts,
              stage: "ready_to_review",
              previousStage: "checking_file",
              rowCount: finished.row_count,
            });

            return { result: { rows }, hasNext: false };
          };

          if (work.chunk === 1) {
            const staged = await stageFile(
              owners,
              work,
              actingPerson,
              records,
              keep,
            );

            if (isOver(staged)) {
              return endedPart(staged, actingPerson);
            }

            if ("stopped" in staged) {
              const recorded = await usable(
                work,
                await records.stop(staged.stopped),
              );

              return isOver(recorded)
                ? endedPart(recorded, actingPerson)
                : NOTHING_LEFT;
            }

            return staged.rows === 0
              ? await finish(0)
              : { result: staged, hasNext: true };
          }

          const chunk = await usable(work, await records.readRows());

          if (isOver(chunk)) {
            return endedPart(chunk, actingPerson);
          }

          const named = chunk.rows.some((row) => sourceIdOf(row) !== undefined)
            ? await usable(work, await records.readSources())
            : { source: undefined };

          if (isOver(named)) {
            return endedPart(named, actingPerson);
          }

          const grouped = await groupRows(
            owners,
            { match },
            { actingPerson, importId: work.subject.id },
            { ...chunk, namespace: named.source },
            keep,
          );

          if ("stopped" in grouped) {
            const recorded = await usable(
              work,
              await records.stop(grouped.stopped),
            );

            return isOver(recorded)
              ? endedPart(recorded, actingPerson)
              : NOTHING_LEFT;
          }

          if (grouped.length > 0) {
            const recorded = await usable(work, await records.record(grouped));

            if (isOver(recorded)) {
              return endedPart(recorded, actingPerson);
            }
          }

          return (work.chunk - 1) * work.chunkSize < chunk.row_count
            ? { result: { rows: grouped.length }, hasNext: true }
            : await finish(grouped.length);
        },
        telemetry,
      );
    }),
  };
}
