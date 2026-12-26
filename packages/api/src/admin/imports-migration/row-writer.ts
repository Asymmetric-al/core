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
  PersonRefusal,
  RowReason,
} from "./import-owners";
import {
  needsFillIn,
  ownPortWrites,
  partIdentity,
  personAdditions,
} from "./row-writes";
import type { RowWrites } from "./row-writes";

type AdditionOwners = Pick<
  ImportOwners,
  "addToHousehold" | "keepOptInEvidence" | "restrictPerson"
>;

export type FillInOwners = AdditionOwners & Pick<ImportOwners, "fillInPerson">;

export interface WrittenRow {
  readonly outcome: RowOutcome | undefined;
  readonly isLost: boolean;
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
    bindingSaved: z.boolean(),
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

export const isAddition = (result: AdditionResult) => WROTE.has(result);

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
  let code: PersonRefusal | undefined;

  return {
    did(result: AdditionResult) {
      wrote ||= isAddition(result);
      kept ||= KEPT.has(result);
    },
    refused(reason: PersonRefusal) {
      code ??= reason;
      isChanged ||= reason === CHANGED;
    },
    lost() {
      isLost = true;
    },
    now: () => ({ wrote, kept, isLost, isChanged, code }),
  };
}

export type Progress = ReturnType<typeof createProgress>;

async function addEach(
  progress: Progress,
  additions: readonly (() => Promise<HouseholdAnswer>)[],
): Promise<void> {
  for (const add of additions) {
    if (progress.now().isLost) {
      return;
    }

    const answer = await add();

    if (answer.outcome === "refused") {
      progress.refused(answer.code);
    } else if (answer.outcome === "authority_lost") {
      progress.lost();
    } else {
      progress.did(answer.outcome);
    }
  }
}

async function addUntilChanged(
  progress: Progress,
  additions: readonly (() => Promise<HouseholdAnswer>)[],
): Promise<void> {
  for (const add of additions) {
    if (progress.now().isChanged) {
      return;
    }

    await addEach(progress, [add]);
  }
}

const restricting = (
  owners: Pick<AdditionOwners, "restrictPerson">,
  write: BoundWrite,
  personId: string,
  { restrictions }: RowWrites,
) =>
  restrictions.map(
    (restriction) => async () =>
      additionAnswer.parse(
        await owners.restrictPerson({
          ...write,
          identity: partIdentity.restriction(write.identity, restriction),
          personId,
          restriction,
        }),
      ),
  );

const evidenceAndHousehold = (
  owners: Omit<AdditionOwners, "restrictPerson">,
  write: ImportWrite,
  { personId, revision }: Pick<HouseholdMember, "personId" | "revision">,
  { optIns, household }: RowWrites,
) => [
  ...optIns.map(
    (given, index) => async () =>
      additionAnswer.parse(
        await owners.keepOptInEvidence({
          ...write,
          identity: partIdentity.optIn(write.identity, index),
          personId,
          given,
        }),
      ),
  ),
  ...(household === undefined
    ? []
    : [
        async () =>
          householdAnswer.parse(
            await owners.addToHousehold({
              ...write,
              identity: partIdentity.household(write.identity),
              personId,
              revision,
              household,
            }),
          ),
      ]),
];

const reasonOf = (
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

export async function finishAddedRow(
  owners: Omit<AdditionOwners, "restrictPerson">,
  write: ImportWrite,
  { use }: ImportChunkRows,
  { ordinal, effects, household_rows: householdRows }: ChunkRow,
  personId: string,
): Promise<WrittenRow> {
  const progress = createProgress();
  const writes = ownPortWrites(use, { effects, householdRows });

  await addUntilChanged(
    progress,
    evidenceAndHousehold(
      owners,
      write,
      { personId, revision: undefined },
      writes,
    ),
  );

  return {
    outcome: {
      row: ordinal,
      addedRecordId: personId,
      reasonCode: reasonOf(progress),
    },
    isLost: progress.now().isLost,
  };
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

export async function fillInRow(
  owners: FillInOwners,
  bound: BoundWrite,
  { use, confirmed_on: today }: ImportChunkRows,
  row: MatchedRow,
): Promise<WrittenRow> {
  const { ordinal, effects, changes, record_id: personId } = row;
  const progress = createProgress();

  const writes = ownPortWrites(
    use,
    { effects, householdRows: row.household_rows },
    changes,
  );

  const additions = personAdditions(use, effects, changes, today);

  await addEach(progress, restricting(owners, bound, personId, writes));

  const stops = progress.now();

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

  let isRefused = false;
  let bindingSaved = false;

  if (
    !stops.isLost &&
    needsFillIn(additions, writes, bound.binding !== undefined)
  ) {
    const answer = fillInAnswer.parse(
      await owners.fillInPerson({
        ...bound,
        record: { id: personId, revision: row.record_revision },
        additions,
      }),
    );

    if (answer.outcome === "authority_lost") {
      progress.lost();
    } else if (answer.outcome === "refused") {
      progress.refused(answer.code);
      isRefused = true;
    } else {
      if (
        (answer.bindingSaved && bound.binding === undefined) ||
        !isEqualSet(
          answer.fields.map(({ field }) => field),
          additions.map(({ field }) => field),
        )
      ) {
        throw new Error("unexpected_failure");
      }

      bindingSaved = answer.bindingSaved;

      for (const { did } of answer.fields) {
        if (isResult(did)) {
          progress.did(did);
        } else {
          progress.refused(did);
        }
      }
    }
  }

  if (progress.now().isLost) {
    return { outcome: undefined, isLost: true };
  }

  if (!isRefused) {
    const { binding: _binding, chosen: _chosen, ...write } = bound;

    await addUntilChanged(
      progress,
      evidenceAndHousehold(
        owners,
        write,
        { personId, revision: row.record_revision },
        writes,
      ),
    );
  }

  const { wrote, isLost } = progress.now();
  const matched = matchedOutcome(progress, row.planned);

  return {
    outcome:
      isLost && !wrote
        ? undefined
        : {
            row: ordinal,
            matched,
            reasonCode: reasonOf(progress, matched, bindingSaved),
          },
    isLost,
  };
}
