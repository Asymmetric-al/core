import type { AccessSubject } from "./data-tools-access";
import type { ImportChunkRows, RowOutcome } from "./import-job-records";
import type { FoundWrite, ImportOwners } from "./import-owners";
import { createProgress, matchedOutcome, reasonOf } from "./row-writer";
import {
  fieldsToClear,
  needsFillIn,
  ownPortWrites,
  partIdentity,
  personChanges,
  personIdentity,
  planIdentity,
} from "./row-writes";
import type { RowWrites } from "./row-writes";

import { foundWrites, receiptFits, reviewedReplacements } from "./write-gate";

type ChunkRow = ImportChunkRows["rows"][number];

interface Part {
  readonly identity: string;
  readonly answers: number;
  readonly isNeeded: boolean;
  readonly checksBinding?: boolean;
  readonly priorOnly?: boolean;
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
  ...optIns.map(({ field }) => ({
    identity: partIdentity.optIn(identity, field),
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

function earlierParts(
  { use, lost_fields: lost }: ImportChunkRows,
  row: ChunkRow,
  identity: string,
  current: readonly Part[],
): readonly Part[] {
  const cleared =
    row.planned === "new"
      ? []
      : (use.clear ?? []).filter(
          (key) => row.withheld_changes.includes(key) && lost.includes(key),
        );

  const missing = new Set([
    ...row.withheld.filter((key) => lost.includes(key)),
    ...cleared,
  ]);

  if (missing.size === 0) {
    return current;
  }

  const parts = new Map(current.map((part) => [part.identity, part]));

  const include = (name: string, required = false) => {
    if (!parts.has(name)) {
      parts.set(name, {
        identity: name,
        answers: 1,
        isNeeded: required,
        priorOnly: !required,
      });
    }
  };

  for (const { key, kind } of use.fields) {
    if (!missing.has(key)) {
      continue;
    }

    if (row.planned !== "new" && row.withheld_restrictions.includes(key)) {
      include(partIdentity.restriction(identity, key), true);
    } else if (kind === "household_id" || kind === "household_person") {
      include(partIdentity.household(identity));
    } else if (kind === "opt_in_date") {
      include(partIdentity.optIn(identity, key));
    } else if (row.planned !== "new" && row.withheld_changes.includes(key)) {
      include(identity);
    }
  }

  for (const field of cleared) {
    include(partIdentity.clear(identity, field));
  }

  return [...parts.values()];
}

function partsOf(
  importId: string,
  chunk: ImportChunkRows,
  row: ChunkRow,
): readonly Part[] {
  const { use, plan_revision: revision, confirmed_on: today } = chunk;
  const { ordinal, effects, household_rows: householdRows } = row;
  const identity = planIdentity(importId, revision, ordinal);
  const given = { effects, householdRows };

  if (row.planned === "new") {
    return earlierParts(chunk, row, identity, [
      {
        identity: personIdentity(importId, ordinal),
        answers: 1,
        isNeeded: true,
      },
      ...evidenceAndHousehold(identity, ownPortWrites(use, given)),
    ]);
  }

  const writes = ownPortWrites(use, given, row.changes);
  const changes = personChanges(use, effects, row.changes, today);

  const mayHaveBinding =
    row.has_source_id &&
    !use.fields.some(
      ({ key, kind }) =>
        kind === "source_id" &&
        row.withheld.includes(key) &&
        !chunk.lost_fields.includes(key),
    );

  return earlierParts(chunk, row, identity, [
    ...writes.restrictions.map((restriction) => ({
      identity: partIdentity.restriction(identity, restriction),
      answers: 1,
      isNeeded: true,
    })),
    ...(row.restores
      ? [
          {
            identity: partIdentity.restore(identity),
            answers: 1,
            isNeeded: true,
          },
        ]
      : []),
    ...(needsFillIn(changes, writes, mayHaveBinding)
      ? [
          {
            identity,
            answers: changes.additions.length + changes.replacements.length,
            isNeeded: true,
            checksBinding: mayHaveBinding,
          },
        ]
      : []),
    ...fieldsToClear(row.changes).map((field) => ({
      identity: partIdentity.clear(identity, field),
      answers: 1,
      isNeeded: true,
    })),
    ...evidenceAndHousehold(identity, writes),
  ]);
}

const savedEffect = ({ part, found }: Known) =>
  found.outcome === "written" &&
  ((part.checksBinding === true && found.bindingSaved === true) ||
    found.effects.length > 0);

const uncertain = ({ part, found }: Known) =>
  found.outcome === "unknown" ||
  (found.outcome === "written" && found.did.length !== found.requested) ||
  (part.checksBinding === true &&
    found.outcome === "written" &&
    found.bindingSaved === undefined);

const isWhole = ({ part, found }: Known) =>
  found.outcome === "written" && found.did.length >= part.answers;

const wasWrittenWithout = (
  { lost_before: lost }: ImportChunkRows,
  { ordinal, effects }: ChunkRow,
) =>
  lost?.some(
    ({ field: missing, first_row: first }) =>
      first <= ordinal && effects.some(({ field }) => field === missing),
  ) === true;

function foundOutcome(
  chunk: ImportChunkRows,
  row: ChunkRow,
  personId: string | undefined,
  known: readonly Known[],
): RowOutcome | undefined {
  const { ordinal, planned } = row;

  if (
    personId === undefined ||
    known.some(
      ({ part, found }) => part.isNeeded && found.outcome !== "written",
    )
  ) {
    return undefined;
  }

  const progress = createProgress(personId, chunk.use);

  for (const { part, found } of known) {
    if (found.outcome === "written") {
      if (part.checksBinding && found.bindingSaved) {
        progress.savedBinding();
      }

      progress.found(part.identity, found);
    }
  }

  if (planned === "new") {
    const person = known[0]?.found;

    return person?.outcome === "written"
      ? {
          row: ordinal,
          addedRecordId: personId,
          leftOut: person.leftOut,
          reasonCode:
            known.every(isWhole) && !wasWrittenWithout(chunk, row)
              ? reasonOf(progress)
              : "row_unfinished",
          effects: progress.now().effects,
        }
      : undefined;
  }

  const result = matchedOutcome(progress, planned);

  return result.matched === "not_filled_in"
    ? undefined
    : {
        row: ordinal,
        ...result,
        ...(progress.now().shared && { leftOut: ["email"] }),
        reasonCode: known.every(isWhole)
          ? reasonOf(progress, result.matched)
          : "row_unfinished",
      };
}

export async function lookUpRows(
  owners: Pick<ImportOwners, "writesOf">,
  actingPerson: AccessSubject,
  importId: string,
  chunk: ImportChunkRows,
): Promise<{
  readonly outcomes: readonly RowOutcome[];
  readonly isSure: boolean;
  readonly unsureRows: number;
  readonly partRows: number;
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
  let unsureRows = 0;
  let partRows = 0;

  for (const { row, parts } of rows) {
    const added =
      row.planned === "new"
        ? answerOf.get(personIdentity(importId, row.ordinal))
        : undefined;

    const addedId = added?.outcome === "written" ? added.personId : undefined;
    const person = row.planned === "new" ? addedId : row.record_id;

    const reviewed = reviewedReplacements(
      chunk,
      row,
      planIdentity(importId, chunk.plan_revision, row.ordinal),
    );

    const known = parts.flatMap((part) => {
      const found = answerOf.get(part.identity);

      if (
        found === undefined ||
        (found.outcome === "written" &&
          (found.personId !== person ||
            !receiptFits(found, part.identity, chunk.use, reviewed)))
      ) {
        return [{ part, found: { outcome: "unknown" as const } }];
      }

      return part.priorOnly === true && found.outcome === "not_written"
        ? []
        : [{ part, found }];
    });

    const isUnknown = known.some(uncertain);
    isSure &&= !isUnknown;

    if (added?.outcome !== "written" && !known.some(savedEffect)) {
      unsureRows += isUnknown ? 1 : 0;
      continue;
    }

    if (isUnknown) {
      partRows += 1;
      continue;
    }

    const outcome = foundOutcome(chunk, row, person, known);

    if (outcome === undefined) {
      partRows += 1;
    } else {
      outcomes.push(outcome);
    }
  }

  return { outcomes, isSure, unsureRows, partRows };
}
