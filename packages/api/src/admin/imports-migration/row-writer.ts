import { z } from "zod";

import type { ColumnUse } from "./column-use";
import { effectsFit, effectsSchema, inRow, isResult } from "./import-effects";
import type { Asked, Receipt, Written } from "./import-effects";
import type {
  ImportChunkRows,
  MatchedOutcome,
  MatchedResult,
  RowOutcome,
} from "./import-job-records";
import { FIELD_RESULTS, PERSON_REFUSALS } from "./import-owners";
import type {
  BoundWrite,
  ClearAnswer,
  EffectPart,
  FieldResult,
  HouseholdAnswer,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  ImportWrite,
  PersonAnswer,
  PersonFilledIn,
  PersonRefusal,
  PersonValue,
  RowEffect,
  RowReason,
} from "./import-owners";
import {
  additionFields,
  fieldsToClear,
  householdFieldsOf,
  listsOf,
  needsFillIn,
  ownPortWrites,
  partIdentity,
  personChanges,
  personIdentity,
  personValues,
  sourceFieldsOf,
  tagFieldsOf,
} from "./row-writes";
import type { RowWrites } from "./row-writes";
import { createWriteGate, leftOutOnAdd, matchesRequest } from "./write-gate";
import type {
  GatedWrite,
  GateOwners,
  KnownWrites,
  Passed,
  ReviewedReplacements,
  WriteGate,
} from "./write-gate";

type AdditionOwners = Pick<
  ImportOwners,
  "addToHousehold" | "keepOptInEvidence" | "restrictPerson"
>;

export type FillInOwners = AdditionOwners &
  Pick<
    ImportOwners,
    | "clearPersonField"
    | "fillInPerson"
    | "replacePersonFields"
    | "restorePerson"
  >;

export type WritePorts = FillInOwners & Pick<ImportOwners, "addPerson">;

type RowOwners = FillInOwners & Partial<Pick<ImportOwners, "addPerson">>;

export interface WrittenRow {
  readonly outcome: RowOutcome | undefined;
  readonly isLost: boolean;
  readonly locked?: readonly string[] | undefined;
}

type ChunkRow = ImportChunkRows["rows"][number];

export type MatchedRow = Exclude<ChunkRow, { planned: "new" }>;

export interface RowToApply {
  readonly write: ImportWrite & Pick<ImportedPerson, "sharedAddress">;
  readonly chosen: boolean;
  readonly chunk: ImportChunkRows;
  readonly row: ChunkRow;
  readonly known: KnownWrites;
  readonly reviewed: ReviewedReplacements | undefined;
  readonly isProtected: boolean;
  readonly prepared: () => Promise<
    Pick<ImportedPerson, "binding" | "separateFrom">
  >;
}

const CHANGED = "changed_since_check";

const refusal = z.enum(PERSON_REFUSALS).catch(CHANGED);

const personAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("added"),
    personId: z.guid(),
    leftOut: leftOutOnAdd,
    effects: effectsSchema,
  }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const additionAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added"), effects: effectsSchema }),
  z.object({ outcome: z.literal("already_there") }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const householdAnswer = z.discriminatedUnion("outcome", [
  ...additionAnswer.options,
  z.object({ outcome: z.literal("kept") }),
]);

const clearAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("cleared"), effects: effectsSchema }),
  z.object({ outcome: z.literal("kept") }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const fillInAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("answered"),
    bindingSaved: z.boolean(),
    fields: z.array(
      z.object({
        field: z.string(),
        did: z.enum([...FIELD_RESULTS, ...PERSON_REFUSALS]).catch(CHANGED),
      }),
    ),
    effects: effectsSchema,
  }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const KEPT: ReadonlySet<FieldResult> = new Set([
  "added_not_current",
  "added_not_main",
  "kept",
]);

const AS_WRITTEN: readonly EffectPart[] = [
  "restriction",
  "person",
  "fill_in",
  "opt_in",
  "household",
];

export function createProgress(
  personId: string,
  use: Pick<ColumnUse, "fields">,
) {
  const tagFields = tagFieldsOf(use);
  const saved = new Map<string, readonly RowEffect[]>();
  let shared = false;
  let bindingSaved = false;
  let kept = false;
  let isLost = false;
  let isChanged = false;
  let locked: readonly string[] | undefined;
  let code: PersonRefusal | undefined;

  const refused = (reason: PersonRefusal) => {
    code ??= reason;
    isChanged ||= reason === CHANGED;
  };

  const save = (
    identity: string,
    receipt: Omit<Receipt, "personId">,
    asked?: Asked,
  ) => {
    if (!effectsFit(identity, { ...receipt, personId }, tagFields, asked)) {
      throw new Error("unexpected_failure");
    }

    for (const result of receipt.did) {
      if (isResult(result)) {
        shared ||= result === "shares_address";
        kept ||= KEPT.has(result);
      } else {
        refused(result);
      }
    }

    saved.delete(identity);
    saved.set(identity, inRow(identity, receipt.effects));
  };

  return {
    save,
    found(identity: string, written: Written) {
      if (written.personId !== personId) {
        throw new Error("temporarily_unavailable");
      }

      save(identity, written);
    },
    refused,
    savedBinding() {
      bindingSaved = true;
    },
    lost() {
      isLost = true;
    },
    ended(fields: readonly string[]) {
      locked = fields;
    },
    now: () => {
      const all = [...saved.values()].flat();

      return {
        effects: AS_WRITTEN.flatMap((part) =>
          all.filter((effect) => effect.part === part),
        ),
        wrote: all.length > 0,
        shared,
        bindingSaved,
        kept,
        isLost,
        isChanged,
        locked,
        code,
      };
    },
  };
}

export type Progress = ReturnType<typeof createProgress>;

type Addition = GatedWrite<ClearAnswer | HouseholdAnswer> & {
  readonly asked?: Asked;
};

const isStopped = (progress: Progress) => {
  const { isLost, locked } = progress.now();

  return isLost || locked !== undefined;
};

async function addEach(
  gate: WriteGate,
  progress: Progress,
  additions: readonly Addition[],
): Promise<void> {
  for (const addition of additions) {
    if (isStopped(progress)) {
      return;
    }

    const { identity, asked } = addition;
    const passed = await gate(addition);

    if (passed.by === "right_ended") {
      progress.ended(passed.locked);
    } else if (passed.by === "protection") {
      progress.refused(CHANGED);
    } else if (passed.by === "earlier_write") {
      progress.found(identity, passed.found);
    } else if (passed.answer.outcome === "refused") {
      progress.refused(passed.answer.code);
    } else if (passed.answer.outcome === "authority_lost") {
      progress.lost();
    } else {
      progress.save(
        identity,
        {
          did: [passed.answer.outcome],
          effects: "effects" in passed.answer ? passed.answer.effects : [],
        },
        asked,
      );
    }
  }
}

async function addUntilChanged(
  gate: WriteGate,
  progress: Progress,
  additions: readonly Addition[],
): Promise<void> {
  for (const addition of additions) {
    if (progress.now().isChanged) {
      return;
    }

    await addEach(gate, progress, [addition]);
  }
}

const restricting = (
  owners: Pick<AdditionOwners, "restrictPerson">,
  write: BoundWrite,
  personId: string,
  { restrictions }: RowWrites,
  sourceFields: readonly string[],
) =>
  restrictions.map((restriction): Addition => {
    const identity = partIdentity.restriction(write.identity, restriction);

    return {
      identity,
      fields: [restriction, ...sourceFields],
      write: async () =>
        additionAnswer.parse(
          await owners.restrictPerson({
            ...write,
            identity,
            personId,
            restriction,
          }),
        ),
    };
  });

const restoring = (
  owners: Pick<FillInOwners, "restorePerson">,
  write: ImportWrite,
  { record_id: personId, record_revision: revision, restores }: MatchedRow,
): readonly Addition[] => {
  const identity = partIdentity.restore(write.identity);

  return restores
    ? [
        {
          identity,
          fields: [],
          write: async () =>
            additionAnswer.parse(
              await owners.restorePerson({
                ...write,
                identity,
                personId,
                revision,
              }),
            ),
        },
      ]
    : [];
};

const evidenceAndHousehold = (
  owners: Omit<AdditionOwners, "restrictPerson">,
  write: ImportWrite,
  { personId, revision }: Pick<HouseholdMember, "personId" | "revision">,
  { optIns, household }: RowWrites,
  householdFields: readonly string[],
): readonly Addition[] => [
  ...optIns.map((given) => {
    const identity = partIdentity.optIn(write.identity, given.field);

    return {
      identity,
      fields: [given.field],
      write: async () =>
        additionAnswer.parse(
          await owners.keepOptInEvidence({
            ...write,
            identity,
            personId,
            given,
          }),
        ),
    };
  }),
  ...(household === undefined
    ? []
    : [
        {
          identity: partIdentity.household(write.identity),
          fields: householdFields,
          asked: { mayAddPerson: household.secondPerson !== undefined },
          write: async () =>
            householdAnswer.parse(
              await owners.addToHousehold({
                ...write,
                identity: partIdentity.household(write.identity),
                personId,
                revision,
                household,
              }),
            ),
        },
      ]),
];

const clearing = (
  owners: Pick<FillInOwners, "clearPersonField">,
  write: ImportWrite,
  { record_id: personId, record_revision: revision, changes }: MatchedRow,
  confirmed: ImportChunkRows["clears_confirmed"],
): readonly Addition[] =>
  fieldsToClear(changes).map((field) => {
    const identity = partIdentity.clear(write.identity, field);

    return {
      identity,
      fields: [field],
      write: async () => {
        const confirmation = confirmed[field];

        if (confirmation === undefined) {
          throw new Error("unexpected_failure");
        }

        return clearAnswer.parse(
          await owners.clearPersonField({
            ...write,
            identity,
            personId,
            revision,
            field,
            confirmation: {
              operationId: confirmation.operation_id,
              values: confirmation.values,
            },
          }),
        );
      },
    };
  });

export const reasonOf = (
  progress: Progress,
  matched?: MatchedOutcome,
  bindingSaved = false,
): RowReason | undefined => {
  const { isLost, code } = progress.now();

  if (isLost || (bindingSaved && matched === "not_filled_in")) {
    return "row_unfinished";
  }

  return code ?? (matched === "not_filled_in" ? "nothing_written" : undefined);
};

const refusedStop = ({
  wrote,
  code,
}: ReturnType<Progress["now"]>): RowReason => {
  if (wrote) {
    return "restriction_partly_saved";
  }

  return code === CHANGED ? CHANGED : "restriction_not_saved";
};

const notYet = (locked: readonly string[]): WrittenRow => ({
  outcome: undefined,
  isLost: false,
  locked,
});

const personAdding = (
  owners: RowOwners,
  { write, chunk: { use }, row: { effects } }: RowToApply,
  identity: string,
  restrictions: readonly string[],
  { binding, separateFrom }: Awaited<ReturnType<RowToApply["prepared"]>>,
): GatedWrite<PersonAnswer> => {
  const values = personValues(use, effects);

  return {
    identity,
    fields: [
      ...values.map(({ field }) => field),
      ...restrictions,
      ...(binding === undefined ? [] : sourceFieldsOf(use, effects)),
    ],
    write: async () => {
      if (owners.addPerson === undefined) {
        throw new Error("unexpected_failure");
      }

      return personAnswer.parse(
        await owners.addPerson({
          ...write,
          identity,
          values,
          restrictions,
          binding,
          separateFrom,
        }),
      );
    },
  };
};

const personOf = (
  passed: Exclude<Passed<PersonAnswer>, { by: "right_ended" }>,
) => {
  if (passed.by === "earlier_write") {
    return passed.found;
  }

  return passed.by === "owner"
    ? passed.answer
    : ({ outcome: "refused", code: CHANGED } as const);
};

async function addRow(
  owners: RowOwners,
  gate: WriteGate,
  asked: RowToApply,
): Promise<WrittenRow> {
  const {
    write,
    chunk: { use },
    row: { ordinal, effects, household_rows: householdRows },
    known,
  } = asked;

  const identity = personIdentity(write.origin.importId, ordinal);
  const writes = ownPortWrites(use, { effects, householdRows });
  const { restrictions } = writes;
  const earlier = known.get(identity);

  const passed =
    earlier === undefined
      ? await gate(
          personAdding(
            owners,
            asked,
            identity,
            restrictions,
            await asked.prepared(),
          ),
        )
      : ({ by: "earlier_write", found: earlier } as const);

  if (passed.by === "right_ended") {
    return notYet(passed.locked);
  }

  const person = personOf(passed);

  if (person.outcome === "refused") {
    return {
      outcome: { row: ordinal, reasonCode: person.code, effects: [] },
      isLost: false,
    };
  }

  if (person.outcome === "authority_lost") {
    return { outcome: undefined, isLost: true };
  }

  const { personId, leftOut } = person;

  if (write.sharedAddress?.keeps === (leftOut?.includes("email") === true)) {
    throw new Error("unexpected_failure");
  }

  const progress = createProgress(personId, use);

  if (person.outcome === "written") {
    progress.found(identity, person);
  } else {
    progress.save(
      identity,
      { did: ["added"], effects: person.effects },
      { restrictions, lists: listsOf(use, effects) },
    );
  }

  for (const [name, found] of known) {
    progress.found(name, found);
  }

  await addUntilChanged(
    gate,
    progress,
    evidenceAndHousehold(
      owners,
      write,
      { personId, revision: undefined },
      writes,
      householdFieldsOf(use, effects),
    ),
  );

  const { isLost, locked, effects: captured } = progress.now();

  return locked === undefined
    ? {
        outcome: {
          row: ordinal,
          addedRecordId: personId,
          leftOut,
          reasonCode: reasonOf(progress),
          effects: captured,
        },
        isLost,
      }
    : notYet(locked);
}

export function matchedOutcome(
  progress: Progress,
  planned: MatchedRow["planned"],
): MatchedResult {
  const { effects, wrote, kept, bindingSaved } = progress.now();

  if (kept || (wrote && planned === "kept")) {
    return {
      matched: "kept",
      savedWithKept: wrote || bindingSaved,
      changed: wrote,
      effects,
    };
  }

  return {
    matched: wrote ? "filled_in" : "not_filled_in",
    changed: wrote,
    effects,
  };
}

const answerFor = (
  progress: Progress,
  { identity, additions, binding, sharedAddress }: PersonFilledIn,
  replacements: readonly PersonValue[],
  answer: z.output<typeof fillInAnswer>,
): boolean => {
  if (answer.outcome === "authority_lost") {
    progress.lost();

    return false;
  }

  if (answer.outcome === "refused") {
    progress.refused(answer.code);

    return true;
  }

  const results = answer.fields.map(({ did }) => did);
  const fieldKeys = answer.fields.map(({ field }) => field);

  if (
    answer.fields.some(
      ({ field, did }) =>
        (did === "shares_address" &&
          (field !== "email" || sharedAddress?.keeps !== false)) ||
        (field === "email" &&
          sharedAddress?.keeps === false &&
          isResult(did) &&
          did !== "shares_address" &&
          did !== "already_there"),
    ) ||
    (answer.bindingSaved && binding === undefined) ||
    !matchesRequest({ additions, replacements }, fieldKeys, results)
  ) {
    throw new Error("unexpected_failure");
  }

  if (answer.bindingSaved) {
    progress.savedBinding();
  }

  progress.save(
    identity,
    { did: results, fieldKeys, effects: answer.effects },
    { additions },
  );

  return false;
};

async function fillIn(
  owners: Pick<FillInOwners, "fillInPerson" | "replacePersonFields">,
  gate: WriteGate,
  progress: Progress,
  request: PersonFilledIn,
  replacements: readonly PersonValue[],
  fields: readonly string[],
): Promise<boolean> {
  const passed = await gate({
    identity: request.identity,
    fields,
    write: async () => {
      const [first, ...rest] = replacements;

      const answer =
        first === undefined
          ? await owners.fillInPerson(request)
          : await owners.replacePersonFields({
              ...request,
              replacements: [first, ...rest],
            });

      return fillInAnswer.parse(answer);
    },
  });

  if (passed.by === "right_ended") {
    progress.ended(passed.locked);

    return false;
  }

  if (passed.by === "protection") {
    progress.refused(CHANGED);

    return true;
  }

  if (passed.by === "earlier_write") {
    const { bindingSaved } = passed.found;

    if (request.binding !== undefined && bindingSaved === undefined) {
      throw new Error("temporarily_unavailable");
    }

    progress.found(request.identity, passed.found);

    if (bindingSaved) {
      progress.savedBinding();
    }

    return false;
  }

  return answerFor(progress, request, replacements, passed.answer);
}

async function fillInRow(
  owners: FillInOwners,
  gate: WriteGate,
  { write, chosen, chunk, known, prepared }: RowToApply,
  row: MatchedRow,
): Promise<WrittenRow> {
  const { use, confirmed_on: today, clears_confirmed: confirmed } = chunk;
  const { ordinal, effects, changes, record_id: personId } = row;
  const { binding } = await prepared();
  const bound = { ...write, binding, chosen };
  const progress = createProgress(personId, use);

  for (const [identity, found] of known) {
    if (identity !== write.identity) {
      progress.found(identity, found);
    }
  }

  const writes = ownPortWrites(
    use,
    { effects, householdRows: row.household_rows },
    changes,
  );

  const updates = personChanges(use, effects, changes, today);
  const { additions, replacements } = updates;

  const sourceFields =
    binding === undefined ? [] : sourceFieldsOf(use, effects);

  await addEach(
    gate,
    progress,
    restricting(owners, bound, personId, writes, sourceFields),
  );

  const stops = progress.now();

  if (stops.locked !== undefined) {
    return notYet(stops.locked);
  }

  if (!stops.isLost && stops.code !== undefined) {
    return {
      outcome: {
        row: ordinal,
        matched: "not_filled_in",
        changed: stops.wrote,
        reasonCode: refusedStop(stops),
        effects: stops.effects,
      },
      isLost: false,
    };
  }

  await addEach(gate, progress, restoring(owners, write, row));

  const { isLost: cannotGoOn, wrote: hasWritten, code } = progress.now();

  if (!cannotGoOn && code !== undefined) {
    return {
      outcome: {
        row: ordinal,
        matched: "not_filled_in",
        changed: hasWritten,
        reasonCode: hasWritten ? "row_unfinished" : code,
        effects: progress.now().effects,
      },
      isLost: false,
    };
  }

  const isDue =
    needsFillIn(updates, writes, binding !== undefined) ||
    known.has(write.identity);

  const isRefused =
    isDue &&
    !cannotGoOn &&
    (await fillIn(
      owners,
      gate,
      progress,
      {
        ...bound,
        record: { id: personId, revision: row.record_revision },
        additions,
      },
      replacements,
      [
        ...additionFields(use, effects, additions),
        ...replacements.map(({ field }) => field),
        ...sourceFields,
      ],
    ));

  if (progress.now().isLost) {
    return { outcome: undefined, isLost: true };
  }

  if (!isRefused) {
    await addUntilChanged(gate, progress, [
      ...clearing(owners, write, row, confirmed),
      ...evidenceAndHousehold(
        owners,
        write,
        { personId, revision: row.record_revision },
        writes,
        householdFieldsOf(use, effects),
      ),
    ]);
  }

  const { wrote, bindingSaved, isLost, locked } = progress.now();

  if (locked !== undefined) {
    return notYet(locked);
  }

  const result = matchedOutcome(progress, row.planned);

  return {
    outcome:
      isLost && !wrote
        ? undefined
        : {
            row: ordinal,
            ...result,
            ...(progress.now().shared && { leftOut: ["email"] }),
            reasonCode: reasonOf(progress, result.matched, bindingSaved),
          },
    isLost,
  };
}

export async function applyImportRow(
  owners: GateOwners & RowOwners,
  asked: RowToApply,
): Promise<WrittenRow> {
  const { write, chunk, row, known, isProtected, reviewed } = asked;
  const { actingPerson, origin } = write;

  const gate = createWriteGate(
    owners,
    { actingPerson, importId: origin.importId },
    chunk.use,
    known,
    isProtected,
    reviewed,
  );

  return row.planned === "new"
    ? await addRow(owners, gate, asked)
    : await fillInRow(owners, gate, asked, row);
}
