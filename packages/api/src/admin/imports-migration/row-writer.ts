import { z } from "zod";

import type {
  ImportChunkRows,
  MatchedOutcome,
  MatchedResult,
  RowOutcome,
} from "./import-job-records";
import { FIELD_RESULTS, PERSON_REFUSALS } from "./import-owners";
import type {
  FieldResult,
  BoundWrite,
  ClearAnswer,
  HouseholdAnswer,
  HouseholdMember,
  ImportOwners,
  ImportWrite,
  PersonAnswer,
  PersonFilledIn,
  PersonRefusal,
  PersonValue,
  RowReason,
} from "./import-owners";
import {
  additionFields,
  fieldsToClear,
  householdFieldsOf,
  needsFillIn,
  ownPortWrites,
  partIdentity,
  personChanges,
  sourceFieldsOf,
} from "./row-writes";
import type { RowWrites } from "./row-writes";
import { matchesRequest } from "./write-gate";
import type { GatedWrite, KnownWrites, WriteGate } from "./write-gate";

type AdditionOwners = Pick<
  ImportOwners,
  "addToHousehold" | "keepOptInEvidence" | "restrictPerson"
>;

export type FillInOwners = AdditionOwners &
  Pick<
    ImportOwners,
    "clearPersonField" | "fillInPerson" | "replacePersonFields"
  >;

export interface WrittenRow {
  readonly outcome: RowOutcome | undefined;
  readonly isLost: boolean;
  readonly locked?: readonly string[] | undefined;
}

type ChunkRow = ImportChunkRows["rows"][number];

export type MatchedRow = Exclude<ChunkRow, { planned: "new" }>;

const CHANGED = "changed_since_check";

const refusal = z.enum(PERSON_REFUSALS).catch(CHANGED);

const additionAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added") }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const householdAnswer = z.discriminatedUnion("outcome", [
  ...additionAnswer.options,
  z.object({ outcome: z.literal("already_there") }),
  z.object({ outcome: z.literal("kept") }),
]);

const clearAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("cleared") }),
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
  }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const WROTE: ReadonlySet<FieldResult> = new Set([
  "shares_address",
  "added",
  "replaced",
  "cleared",
  "added_not_current",
  "added_not_main",
]);

export const isWritten = (result: FieldResult) => WROTE.has(result);

const KEPT: ReadonlySet<FieldResult> = new Set([
  "added_not_current",
  "added_not_main",
  "kept",
]);

export const isResult = (
  did: FieldResult | PersonRefusal,
): did is FieldResult => FIELD_RESULTS.some((result) => result === did);

export function createProgress() {
  let wrote = false;
  let shared = false;
  let bindingSaved = false;
  let kept = false;
  let isLost = false;
  let isChanged = false;
  let locked: readonly string[] | undefined;
  let code: PersonRefusal | undefined;

  return {
    did(result: FieldResult) {
      wrote ||= isWritten(result);
      shared ||= result === "shares_address";
      kept ||= KEPT.has(result);
    },
    refused(reason: PersonRefusal) {
      code ??= reason;
      isChanged ||= reason === CHANGED;
    },
    savedBinding() {
      bindingSaved = true;
    },
    lost() {
      isLost = true;
    },
    ended(fields: readonly string[]) {
      locked = fields;
    },
    now: () => ({
      wrote,
      shared,
      bindingSaved,
      kept,
      isLost,
      isChanged,
      locked,
      code,
    }),
  };
}

export type Progress = ReturnType<typeof createProgress>;

export const didAll = (
  progress: Progress,
  did: readonly (FieldResult | PersonRefusal)[],
) => {
  for (const result of did) {
    if (isResult(result)) {
      progress.did(result);
    } else {
      progress.refused(result);
    }
  }
};

type Addition = GatedWrite<ClearAnswer | HouseholdAnswer>;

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

    const passed = await gate(addition);

    if (passed.by === "right_ended") {
      progress.ended(passed.locked);
    } else if (passed.by === "protection") {
      progress.refused(CHANGED);
    } else if (passed.by === "earlier_write") {
      didAll(progress, passed.found.did);
    } else if (passed.answer.outcome === "refused") {
      progress.refused(passed.answer.code);
    } else if (passed.answer.outcome === "authority_lost") {
      progress.lost();
    } else {
      progress.did(passed.answer.outcome);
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

type PersonAdded = Omit<
  Extract<PersonAnswer, { readonly outcome: "added" }>,
  "outcome"
>;

export async function finishAddedRow(
  owners: Omit<AdditionOwners, "restrictPerson">,
  gate: WriteGate,
  write: ImportWrite,
  { use }: ImportChunkRows,
  { ordinal, effects, household_rows: householdRows }: ChunkRow,
  { personId, leftOut }: PersonAdded,
): Promise<WrittenRow> {
  const progress = createProgress();
  const writes = ownPortWrites(use, { effects, householdRows });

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

  const { isLost, locked } = progress.now();

  return locked === undefined
    ? {
        outcome: {
          row: ordinal,
          addedRecordId: personId,
          leftOut,
          reasonCode: reasonOf(progress),
        },
        isLost,
      }
    : { outcome: undefined, isLost: false, locked };
}

export function matchedOutcome(
  progress: Progress,
  planned: MatchedRow["planned"],
): MatchedResult {
  const { wrote, kept, bindingSaved } = progress.now();

  if (kept || (wrote && planned === "kept")) {
    return {
      matched: "kept",
      savedWithKept: wrote || bindingSaved,
      changed: wrote,
    };
  }

  return { matched: wrote ? "filled_in" : "not_filled_in", changed: wrote };
}

const answerFor = (
  progress: Progress,
  { additions, binding, sharedAddress }: PersonFilledIn,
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

  if (
    answer.fields.some(
      ({ field, did }) =>
        (did === "shares_address" &&
          (field !== "email" || sharedAddress?.keeps !== false)) ||
        (field === "email" &&
          sharedAddress?.keeps === false &&
          isResult(did) &&
          did !== "shares_address"),
    ) ||
    (answer.bindingSaved && binding === undefined) ||
    !matchesRequest(
      { additions, replacements },
      answer.fields.map(({ field }) => field),
      results,
    )
  ) {
    throw new Error("unexpected_failure");
  }

  if (answer.bindingSaved) {
    progress.savedBinding();
  }

  didAll(progress, results);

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
    if (
      passed.found.personId !== request.record.id ||
      (request.binding !== undefined && passed.found.bindingSaved === undefined)
    ) {
      throw new Error("temporarily_unavailable");
    }

    if (passed.found.bindingSaved) {
      progress.savedBinding();
    }

    didAll(progress, passed.found.did);

    return false;
  }

  return answerFor(progress, request, replacements, passed.answer);
}

const notYet = (locked: readonly string[]): WrittenRow => ({
  outcome: undefined,
  isLost: false,
  locked,
});

export async function fillInRow(
  owners: FillInOwners,
  gate: WriteGate,
  known: KnownWrites,
  bound: BoundWrite,
  { use, confirmed_on: today, clears_confirmed: confirmed }: ImportChunkRows,
  row: MatchedRow,
): Promise<WrittenRow> {
  const { ordinal, effects, changes, record_id: personId } = row;
  const progress = createProgress();

  for (const [identity, found] of known) {
    if (identity !== bound.identity) {
      didAll(progress, found.did);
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
    bound.binding === undefined ? [] : sourceFieldsOf(use, effects);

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
      },
      isLost: false,
    };
  }

  const isDue =
    needsFillIn(updates, writes, bound.binding !== undefined) ||
    known.has(bound.identity);

  const isRefused =
    isDue &&
    !stops.isLost &&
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
    const { binding: _binding, chosen: _chosen, ...write } = bound;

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
