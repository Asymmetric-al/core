import { z } from "zod";

import type {
  ImportChunkRows,
  MatchedOutcome,
  RowOutcome,
} from "./import-job-records";
import { PERSON_REFUSALS } from "./import-owners";
import type {
  AdditionAnswer,
  ImportOwners,
  ImportWrite,
  PersonRefusal,
  RowReason,
} from "./import-owners";
import { ownPortWrites, personAdditions } from "./row-writes";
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

type MatchedRow = Exclude<ChunkRow, { planned: "new" }>;

const refusal = z.enum(PERSON_REFUSALS).catch("owner_refused");

const additionAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("added") }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const fillInAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("answered"),
    fields: z.array(
      z.object({
        field: z.string(),
        did: z
          .enum(["added", "kept", ...PERSON_REFUSALS])
          .catch("owner_refused"),
      }),
    ),
  }),
  z.object({ outcome: z.literal("refused"), code: refusal }),
  z.object({ outcome: z.literal("authority_lost") }),
]);

const isEqualSet = (first: readonly string[], second: readonly string[]) =>
  first.length === second.length &&
  new Set(first).size === new Set([...first, ...second]).size;

function createProgress() {
  let wrote = false;
  let kept = false;
  let isLost = false;
  let code: PersonRefusal | undefined;

  return {
    added() {
      wrote = true;
    },
    kept() {
      kept = true;
    },
    refused(reason: PersonRefusal) {
      code ??= reason;
    },
    lost() {
      isLost = true;
    },
    now: () => ({ wrote, kept, isLost, code }),
  };
}

type Progress = ReturnType<typeof createProgress>;

async function addEach(
  progress: Progress,
  additions: readonly (() => Promise<AdditionAnswer>)[],
): Promise<void> {
  for (const add of additions) {
    if (progress.now().isLost) {
      return;
    }

    const answer = additionAnswer.parse(await add());

    if (answer.outcome === "added") {
      progress.added();
    } else if (answer.outcome === "refused") {
      progress.refused(answer.code);
    } else {
      progress.lost();
    }
  }
}

const restricting = (
  owners: AdditionOwners,
  write: ImportWrite,
  personId: string,
  { restrictions }: RowWrites,
) =>
  restrictions.map(
    (restriction) => async () =>
      await owners.restrictPerson({
        ...write,
        identity: `${write.identity}/restriction/${restriction}`,
        personId,
        restriction,
      }),
  );

const evidenceAndHousehold = (
  owners: AdditionOwners,
  write: ImportWrite,
  personId: string,
  { optIns, household }: RowWrites,
) => [
  ...optIns.map(
    (given, index) => async () =>
      await owners.keepOptInEvidence({
        ...write,
        identity: `${write.identity}/opt-in/${index + 1}`,
        personId,
        given,
      }),
  ),
  ...(household === undefined
    ? []
    : [
        async () =>
          await owners.addToHousehold({
            ...write,
            identity: `${write.identity}/household`,
            personId,
            household,
          }),
      ]),
];

const reasonOf = (progress: Progress): RowReason | undefined => {
  const { isLost, code } = progress.now();

  return isLost ? "row_unfinished" : code;
};

export async function finishAddedRow(
  owners: AdditionOwners,
  write: ImportWrite,
  { use }: ImportChunkRows,
  { ordinal, effects, household_rows: householdRows }: ChunkRow,
  personId: string,
): Promise<WrittenRow> {
  const progress = createProgress();
  const writes = ownPortWrites(use, { effects, householdRows });

  await addEach(progress, [
    ...restricting(owners, write, personId, writes),
    ...evidenceAndHousehold(owners, write, personId, writes),
  ]);

  return {
    outcome: {
      row: ordinal,
      addedRecordId: personId,
      reasonCode: reasonOf(progress),
    },
    isLost: progress.now().isLost,
  };
}

function matchedOutcome(
  progress: Progress,
  planned: MatchedRow["planned"],
): MatchedOutcome {
  const { wrote, kept, code } = progress.now();

  if (kept) {
    return "kept";
  }

  if (code !== undefined && !wrote) {
    return "not_filled_in";
  }

  return planned === "kept" ? "kept" : "filled_in";
}

export async function fillInRow(
  owners: FillInOwners,
  write: ImportWrite,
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

  await addEach(progress, restricting(owners, write, personId, writes));

  if (additions.length > 0 && !progress.now().isLost) {
    const answer = fillInAnswer.parse(
      await owners.fillInPerson({
        ...write,
        record: { id: personId, revision: row.record_revision },
        additions,
      }),
    );

    if (answer.outcome === "authority_lost") {
      progress.lost();
    } else if (answer.outcome === "refused") {
      progress.refused(answer.code);
    } else {
      if (
        !isEqualSet(
          answer.fields.map(({ field }) => field),
          additions.map(({ field }) => field),
        )
      ) {
        throw new Error("unexpected_failure");
      }

      for (const { did } of answer.fields) {
        if (did === "added") {
          progress.added();
        } else if (did === "kept") {
          progress.kept();
        } else {
          progress.refused(did);
        }
      }
    }
  }

  await addEach(
    progress,
    evidenceAndHousehold(owners, write, personId, writes),
  );

  const { wrote, isLost } = progress.now();

  return {
    outcome:
      isLost && !wrote
        ? undefined
        : {
            row: ordinal,
            matched: matchedOutcome(progress, row.planned),
            reasonCode: reasonOf(progress),
          },
    isLost,
  };
}
