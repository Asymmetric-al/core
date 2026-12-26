import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type { ImportChunkRows, RowOutcome } from "./import-job-records";
import { ADDITION_RESULTS } from "./import-owners";
import type { FoundWrite, ImportOwners } from "./import-owners";
import { createProgress, isAddition, matchedOutcome } from "./row-writer";
import type { MatchedRow } from "./row-writer";
import {
  needsFillIn,
  ownPortWrites,
  partIdentity,
  personAdditions,
  personIdentity,
  planIdentity,
} from "./row-writes";
import type { RowWrites } from "./row-writes";

const foundWrites: z.ZodType<readonly FoundWrite[]> = z.array(
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("written"),
      personId: z.guid(),
      bindingSaved: z.boolean().optional(),
      did: z.array(z.enum(ADDITION_RESULTS)),
    }),
    z.object({ outcome: z.literal("not_written") }),
    z.object({ outcome: z.literal("unknown") }),
  ]),
);

type ChunkRow = ImportChunkRows["rows"][number];

interface Part {
  readonly identity: string;
  readonly answers: number;
  readonly isNeeded: boolean;
  readonly checksBinding?: boolean;
}

interface RowParts {
  readonly row: ChunkRow;
  readonly parts: readonly Part[];
}

interface Known {
  readonly part: Part;
  readonly found: FoundWrite;
}

const evidenceAndHousehold = (
  identity: string,
  { optIns, household }: RowWrites,
): readonly Part[] => [
  ...optIns.map((_given, index) => ({
    identity: partIdentity.optIn(identity, index),
    answers: 1,
    isNeeded: false,
  })),
  ...(household === undefined
    ? []
    : [
        {
          identity: partIdentity.household(identity),
          answers: 1,
          isNeeded: false,
        },
      ]),
];

function partsOf(
  importId: string,
  { use, plan_revision: revision, confirmed_on: today }: ImportChunkRows,
  row: ChunkRow,
): readonly Part[] {
  const { ordinal, effects, household_rows: householdRows } = row;
  const identity = planIdentity(importId, revision, ordinal);
  const given = { effects, householdRows };

  if (row.planned === "new") {
    return [
      {
        identity: personIdentity(importId, ordinal),
        answers: 1,
        isNeeded: true,
      },
      ...evidenceAndHousehold(identity, ownPortWrites(use, given)),
    ];
  }

  const writes = ownPortWrites(use, given, row.changes);
  const additions = personAdditions(use, effects, row.changes, today);

  return [
    ...writes.restrictions.map((restriction) => ({
      identity: partIdentity.restriction(identity, restriction),
      answers: 1,
      isNeeded: true,
    })),
    ...(needsFillIn(additions, writes, row.has_source_id)
      ? [
          {
            identity,
            answers: additions.length,
            isNeeded: true,
            checksBinding: row.has_source_id,
          },
        ]
      : []),
    ...evidenceAndHousehold(identity, writes),
  ];
}

const savedEffect = ({ part, found }: Known) =>
  found.outcome === "written" &&
  ((part.checksBinding === true && found.bindingSaved === true) ||
    found.did.some(isAddition));

const uncertain = ({ part, found }: Known) =>
  found.outcome === "unknown" ||
  (part.checksBinding === true &&
    found.outcome === "written" &&
    found.bindingSaved === undefined);

const isWhole = ({ part, found }: Known) =>
  found.outcome === "written" && found.did.length >= part.answers;

function foundMatched(
  { ordinal, planned }: MatchedRow,
  known: readonly Known[],
): RowOutcome | undefined {
  if (
    known.some(
      ({ part, found }) => part.isNeeded && found.outcome !== "written",
    )
  ) {
    return undefined;
  }

  const progress = createProgress();

  for (const { found } of known) {
    if (found.outcome === "written") {
      for (const result of found.did) {
        progress.did(result);
      }
    }
  }

  const matched = matchedOutcome(progress, planned);

  return matched === "not_filled_in"
    ? undefined
    : {
        row: ordinal,
        matched,
        reasonCode: known.every(isWhole) ? undefined : "row_unfinished",
      };
}

function foundNew(
  { ordinal }: ChunkRow,
  known: readonly Known[],
): RowOutcome | undefined {
  const [person] = known;

  return person?.found.outcome === "written"
    ? {
        row: ordinal,
        addedRecordId: person.found.personId,
        reasonCode: known.every(({ found }) => found.outcome === "written")
          ? undefined
          : "row_unfinished",
      }
    : undefined;
}

export async function lookUpRows(
  owners: Pick<ImportOwners, "writesOf">,
  actingPerson: AccessSubject,
  importId: string,
  chunk: ImportChunkRows,
): Promise<{
  readonly outcomes: readonly RowOutcome[];
  readonly isSure: boolean;
  readonly wrotePart: boolean;
}> {
  const rows = chunk.rows.map((row): RowParts => ({
    row,
    parts: partsOf(importId, chunk, row),
  }));

  const identities = rows.flatMap(({ parts }) =>
    parts.map(({ identity }) => identity),
  );

  const answers =
    identities.length === 0
      ? []
      : foundWrites.parse(
          await owners.writesOf({ actingPerson, importId, identities }),
        );

  if (answers.length !== identities.length) {
    throw new Error("unexpected_failure");
  }

  const answerOf = new Map(
    identities.map((identity, index) => [identity, answers[index]]),
  );

  const outcomes: RowOutcome[] = [];
  let isSure = true;
  let wrotePart = false;

  for (const { row, parts } of rows) {
    const known = parts.map((part) => ({
      part,
      found: answerOf.get(part.identity) ?? { outcome: "unknown" as const },
    }));

    const isUnknown = known.some(uncertain);
    isSure &&= !isUnknown;

    const addedPerson =
      row.planned === "new" && known[0]?.found.outcome === "written";

    if (!addedPerson && !known.some(savedEffect)) {
      continue;
    }

    if (isUnknown) {
      wrotePart = true;
      continue;
    }

    const outcome =
      row.planned === "new" ? foundNew(row, known) : foundMatched(row, known);

    if (outcome === undefined) {
      wrotePart = true;
    } else {
      outcomes.push(outcome);
    }
  }

  return { outcomes, isSure, wrotePart };
}
