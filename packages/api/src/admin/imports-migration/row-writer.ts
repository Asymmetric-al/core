import { z } from "zod";

import type {
  ImportChunkRows,
  MatchedOutcome,
  RowOutcome,
} from "./import-job-records";
import { ADDITION_RESULTS, PERSON_REFUSALS } from "./import-owners";
import type {
  AdditionResult,
  BoundWrite,
  HouseholdAnswer,
  HouseholdMember,
  ImportOwners,
  ImportWrite,
  PersonAddition,
  PersonFilledIn,
  PersonRefusal,
  RowReason,
} from "./import-owners";
import {
  additionFields,
  answersOwed,
  householdFieldsOf,
  ownPortWrites,
  partIdentity,
  personAdditions,
  sourceFieldsOf,
} from "./row-writes";
import type { RowWrites } from "./row-writes";
import type { GatedWrite, KnownWrites, WriteGate } from "./write-gate";

type AdditionOwners = Pick<
  ImportOwners,
  "addToHousehold" | "keepOptInEvidence" | "restrictPerson"
>;

export type FillInOwners = AdditionOwners & Pick<ImportOwners, "fillInPerson">;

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

const fillInAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("answered"),
    fields: z.array(
      z.object({
        field: z.string(),
        did: z.enum([...ADDITION_RESULTS, ...PERSON_REFUSALS]).catch(CHANGED),
      }),
    ),
  }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const isEqualSet = (first: readonly string[], second: readonly string[]) =>
  first.length === second.length &&
  new Set(first).size === new Set([...first, ...second]).size;

const WROTE: ReadonlySet<AdditionResult> = new Set([
  "added",
  "added_not_current",
  "added_not_main",
]);

const KEPT: ReadonlySet<AdditionResult> = new Set([
  "added_not_current",
  "added_not_main",
  "kept",
]);

const isResult = (did: AdditionResult | PersonRefusal): did is AdditionResult =>
  ADDITION_RESULTS.some((result) => result === did);

export function createProgress() {
  let wrote = false;
  let kept = false;
  let isLost = false;
  let isChanged = false;
  let isPartly = false;
  let locked: readonly string[] | undefined;
  let code: PersonRefusal | undefined;

  return {
    did(result: AdditionResult) {
      wrote ||= WROTE.has(result);
      kept ||= KEPT.has(result);
    },
    refused(reason: PersonRefusal) {
      code ??= reason;
      isChanged ||= reason === CHANGED;
    },
    lost() {
      isLost = true;
    },
    partly() {
      isPartly = true;
    },
    ended(fields: readonly string[]) {
      locked = fields;
    },
    now: () => ({ wrote, kept, isLost, isChanged, isPartly, locked, code }),
  };
}

export type Progress = ReturnType<typeof createProgress>;

const didAll = (progress: Progress, did: readonly AdditionResult[]) => {
  for (const result of did) {
    progress.did(result);
  }
};

type Addition = GatedWrite<HouseholdAnswer>;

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

const reasonOf = (progress: Progress): RowReason | undefined => {
  const { isLost, isPartly, code } = progress.now();

  return isLost
    ? "row_unfinished"
    : (code ?? (isPartly ? "row_unfinished" : undefined));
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

export async function finishAddedRow(
  owners: Omit<AdditionOwners, "restrictPerson">,
  gate: WriteGate,
  write: ImportWrite,
  { use }: ImportChunkRows,
  { ordinal, effects, household_rows: householdRows }: ChunkRow,
  personId: string,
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
          reasonCode: reasonOf(progress),
        },
        isLost,
      }
    : { outcome: undefined, isLost: false, locked };
}

export function matchedOutcome(
  progress: Progress,
  planned: MatchedRow["planned"],
): MatchedOutcome {
  const { wrote, kept } = progress.now();

  if (kept) {
    return "kept";
  }

  if (!wrote) {
    return "not_filled_in";
  }

  return planned === "kept" ? "kept" : "filled_in";
}

const answerFor = (
  progress: Progress,
  additions: readonly PersonAddition[],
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

  if (
    !isEqualSet(
      answer.fields.map(({ field }) => field),
      additions.map(({ field }) => field),
    )
  ) {
    throw new Error("unexpected_failure");
  }

  for (const { did } of answer.fields) {
    if (isResult(did)) {
      progress.did(did);
    } else {
      progress.refused(did);
    }
  }

  return false;
};

async function fillIn(
  owners: Pick<FillInOwners, "fillInPerson">,
  gate: WriteGate,
  progress: Progress,
  request: PersonFilledIn,
  fields: readonly string[],
  owed: number,
): Promise<boolean> {
  const passed = await gate({
    identity: request.identity,
    fields,
    write: async () => fillInAnswer.parse(await owners.fillInPerson(request)),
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
    didAll(progress, passed.found.did);

    if (passed.found.did.length < owed) {
      progress.partly();
    }

    return false;
  }

  return answerFor(progress, request.additions, passed.answer);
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
  { use, confirmed_on: today, lost_fields: lost }: ImportChunkRows,
  row: MatchedRow,
): Promise<WrittenRow> {
  const { ordinal, effects, changes, record_id: personId } = row;
  const progress = createProgress();

  for (const { did } of known.values()) {
    didAll(progress, did);
  }

  const writes = ownPortWrites(
    use,
    { effects, householdRows: row.household_rows },
    changes,
  );

  const additions = personAdditions(use, effects, changes, today);
  const sourceFields = bound.binding === undefined ? [] : sourceFieldsOf(use);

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
        reasonCode: refusedStop(stops),
      },
      isLost: false,
    };
  }

  const bindsAlone =
    bound.binding !== undefined && writes.restrictions.length === 0;

  const isDue = additions.length > 0 || bindsAlone || known.has(bound.identity);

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
      [...additionFields(use, effects, additions), ...sourceFields],
      answersOwed(
        use,
        additions,
        row.withheld_changes.filter((key) => lost.includes(key)),
      ),
    ));

  if (progress.now().isLost) {
    return { outcome: undefined, isLost: true };
  }

  if (!isRefused) {
    const { binding: _binding, chosen: _chosen, ...write } = bound;

    await addUntilChanged(
      gate,
      progress,
      evidenceAndHousehold(
        owners,
        write,
        { personId, revision: row.record_revision },
        writes,
        householdFieldsOf(use, effects),
      ),
    );
  }

  const { wrote, isLost, locked } = progress.now();

  if (locked !== undefined) {
    return notYet(locked);
  }

  const matched = matchedOutcome(progress, row.planned);

  return {
    outcome:
      isLost && !wrote
        ? undefined
        : {
            row: ordinal,
            matched,
            reasonCode:
              reasonOf(progress) ??
              (matched === "not_filled_in" ? "nothing_written" : undefined),
          },
    isLost,
  };
}
