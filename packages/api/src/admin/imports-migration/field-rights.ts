import { z } from "zod";

import { canReplace } from "./column-modes";
import { fileVisibility } from "./column-use";
import type { AccessSubject } from "./data-tools-access";
import type { FileRestrictions } from "./import-file-records";
import type { ImportChunkRows } from "./import-job-records";
import type { ImportOwners, PeopleField, RowReason } from "./import-owners";
import type { FoundImport, ImportRecord } from "./import-records";
import { cannotResumeReplacing, cannotResumeWithout } from "./import-words";
import {
  readGroupSight,
  readSights,
  reviewPages,
  seesMatch,
  seesPeers,
} from "./record-sight";
import { isDecidedTogether, ROWS_AT_ONCE } from "./review-records";
import type {
  AskedAbout,
  createReviewRecords,
  ReviewRow,
  RowsWanted,
} from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import {
  fieldsToClear,
  hasSomethingToWrite,
  ownPortWrites,
  partIdentity,
  restrictionsOf,
} from "./row-writes";
import type { KnownWrites } from "./write-gate";

export type FieldRights = Pick<ImportOwners, "mayEditFields">;

type Review = ReturnType<typeof createReviewRecords>;

export async function editableAmong(
  owners: FieldRights,
  actingPerson: AccessSubject,
  fields: readonly string[],
): Promise<ReadonlySet<string>> {
  if (fields.length === 0) {
    return new Set();
  }

  const answers = z
    .array(z.boolean())
    .safeParse(await owners.mayEditFields({ actingPerson, fields })).data;

  if (answers?.length !== fields.length) {
    throw new Error("unexpected_failure");
  }

  return new Set(fields.filter((_, index) => answers[index] === true));
}

export async function lockedAmong<Field extends Pick<PeopleField, "key">>(
  owners: FieldRights,
  actingPerson: AccessSubject,
  fields: readonly Field[],
): Promise<readonly Field[]> {
  const editable = await editableAmong(
    owners,
    actingPerson,
    fields.map(({ key }) => key),
  );

  return fields.filter(({ key }) => !editable.has(key));
}

export async function optionFieldFor(
  owners: Pick<ImportOwners, "mayEditFields" | "peopleFields">,
  subject: AccessSubject,
  {
    mapping,
    restrictions,
  }: Pick<FoundImport, "mapping"> & {
    readonly restrictions?: FileRestrictions;
  },
  column: number,
) {
  const { fields } = await owners.peopleFields(subject);

  const locked = new Set(
    (await lockedAmong(owners, subject, fields)).map(({ key }) => key),
  );

  const { hidden } = fileVisibility(
    mapping,
    restrictions ?? [],
    fields,
    locked,
  );

  if (hidden.has(column)) {
    return refuse("access_refused");
  }

  const chosen = mapping?.columns.find((item) => item.column === column);
  const key = chosen?.field;

  if (
    !mapping?.confirmed ||
    key === null ||
    key === undefined ||
    chosen?.refused !== undefined
  ) {
    return refuse("columns_not_confirmed");
  }

  if (locked.has(key)) {
    return refuse("field_not_editable");
  }

  const field = fields.find(
    (candidate) => candidate.key === key && candidate.kind === "option",
  );

  if (field?.options === undefined) {
    return refuse("check_out_of_date");
  }

  return {
    outcome: "found" as const,
    key,
    label: field.label,
    options: field.options.choices,
  };
}

export function whyUnfinished(
  { use }: ImportChunkRows,
  row: Exclude<ImportChunkRows["rows"][number], { planned: "new" }>,
  known: KnownWrites,
  identity: string,
): RowReason {
  const { restrictions } = ownPortWrites(
    use,
    { effects: row.effects, householdRows: row.household_rows },
    row.changes,
  );

  return [...restrictions, ...row.withheld_restrictions].every((key) =>
    known.has(partIdentity.restriction(identity, key)),
  )
    ? "row_unfinished"
    : "restriction_partly_saved";
}

export function whyNotWritten(
  { use, required_fields: required }: ImportChunkRows,
  row: ImportChunkRows["rows"][number],
  known: KnownWrites,
  identity: string,
): RowReason | undefined {
  const { withheld } = row;
  const isNew = row.planned === "new";

  const isWhole =
    withheld.length === 0 && (isNew || row.withheld_changes.length === 0);

  if (isWhole || (isNew && known.size > 0)) {
    return undefined;
  }

  const unsaved = row.withheld_restrictions.some(
    (key) => !known.has(partIdentity.restriction(identity, key)),
  );

  if (unsaved) {
    return known.size === 0
      ? "restriction_not_saved"
      : "restriction_partly_saved";
  }

  if (known.size > 0 || (!isNew && row.restores)) {
    return undefined;
  }

  const lacksRequired = isNew && required.some((key) => withheld.includes(key));

  return lacksRequired ||
    !hasSomethingToWrite(
      use,
      { effects: row.effects, householdRows: row.household_rows },
      isNew ? undefined : row.changes,
    )
    ? "fields_not_editable"
    : undefined;
}

const writeGroups = ["new", "fill_in", "kept"] as const;

const restoresPerson = (row: ReviewRow) =>
  isDecidedTogether(row) && row.decision === "use_match";

const proposesWrite = (row: ReviewRow) =>
  row.group === "new" ||
  restoresPerson(row) ||
  ((row.group === "fill_in" || row.group === "kept") &&
    row.changes?.some(({ kept }) => !kept) === true);

export type LockedRestrictions = ReadonlyMap<
  string | number | null,
  readonly string[]
>;

export async function lockedRestrictions(
  review: Review,
  wanted: Pick<RowsWanted, "importId" | "planRevision">,
  asked: AskedAbout,
  fields: readonly PeopleField[],
  locked: ReadonlySet<string>,
): Promise<LockedRestrictions | Refused> {
  const canLack = fields.some(
    ({ key, kind }) => kind === "restriction" && locked.has(key),
  );

  if (!canLack) {
    return new Map();
  }

  const found = await review.readRestrictions(wanted, asked, locked);

  if (found.outcome === "refused") {
    return found;
  }

  return new Map(
    [
      ...found.people.map((person) => ({ ...person, of: person.record_id })),
      ...found.rows.map((row) => ({ ...row, of: row.row })),
    ].flatMap(({ of, restrictions }) => {
      const lacking = restrictions.filter((key) => locked.has(key));

      return lacking.length === 0 ? [] : [[of, lacking] as const];
    }),
  );
}

export const restoredPeople = (rows: readonly ReviewRow[]) =>
  rows.flatMap((row) =>
    restoresPerson(row) && row.record_id !== null ? [row.record_id] : [],
  );

export const askedAbout = (rows: readonly ReviewRow[]): AskedAbout => ({
  people: restoredPeople(rows),
  rows: rows.flatMap(({ group, row }) => (group === "new" ? [row] : [])),
});

export function blockingFields(
  row: ReviewRow,
  fields: readonly PeopleField[],
  locked: ReadonlySet<string>,
  lacking: LockedRestrictions,
): readonly string[] {
  if (locked.size === 0 || !proposesWrite(row)) {
    return [];
  }

  if (row.group === "new") {
    const missing = fields.flatMap(({ key, required }) =>
      required && locked.has(key) ? [key] : [],
    );

    if (missing.length > 0) {
      return missing;
    }
  }

  const values = row.cells.flatMap(({ field, value }) =>
    field === null || value.trim() === "" ? [] : [{ field, value }],
  );

  const use = { fields: [...fields] };

  const ofOwnPerson = restoresPerson(row) ? row.record_id : null;

  const restrictions = [
    ...new Set([
      ...restrictionsOf(use, values).filter((key) => locked.has(key)),
      ...(lacking.get(row.group === "new" ? row.row : ofOwnPerson) ?? []),
    ]),
  ];

  if (restrictions.length > 0 || restoresPerson(row)) {
    return restrictions;
  }

  const changes = row.changes ?? [];
  const lockedClears = fieldsToClear(changes).filter((key) => locked.has(key));

  const without = [
    ...values.flatMap(({ field }) => (locked.has(field) ? [field] : [])),
    ...lockedClears,
  ];

  if (without.length === 0) {
    return [];
  }

  const remains = hasSomethingToWrite(
    use,
    {
      effects: values.filter(({ field }) => !locked.has(field)),
      householdRows: row.household_rows,
    },
    row.group === "new"
      ? undefined
      : changes.filter(({ field }) => !lockedClears.includes(field)),
  );

  if (remains) {
    return [];
  }

  const blocked = changes.flatMap(({ field, kept }) =>
    !kept && locked.has(field) ? [field] : [],
  );

  return blocked.length === 0 ? without : blocked;
}

type Sight = Pick<ImportOwners, "sightOf"> | undefined;

type Fitted = Exclude<
  Awaited<ReturnType<Review["readDuplicates"]>>,
  Refused
>["fitted"];

export async function fitsSeen(
  owners: Sight,
  subject: AccessSubject,
  fitted: Fitted,
): Promise<ReadonlyMap<number, number>> {
  const sights = await readSights(
    owners,
    subject,
    fitted.flatMap(({ record_ids: ids }) =>
      ids.map((id) => ({ record_id: id })),
    ),
  );

  return new Map(
    fitted.flatMap(({ row, record_ids: ids }) =>
      ids.every((id) => seesMatch({ record_id: id }, sights))
        ? [[row, ids.length] as const]
        : [],
    ),
  );
}

export async function visibleFits(
  review: Review,
  owners: Sight,
  subject: AccessSubject,
  { importId, planRevision }: Pick<RowsWanted, "importId" | "planRevision">,
  rows: readonly number[],
): Promise<ReadonlyMap<number, number> | Refused> {
  if (rows.length === 0) {
    return new Map();
  }

  const found = await review.readDuplicates(importId, rows);

  if (found.outcome === "refused") {
    return found;
  }

  if (found.plan_revision !== planRevision) {
    return refuse("changed_elsewhere");
  }

  return await fitsSeen(owners, subject, found.fitted);
}

const isDecidedWrite = (row: ReviewRow) =>
  (row.decision === "add_as_new" || row.decision === "use_match") &&
  proposesWrite(row);

export const isWriteWithheld = (
  row: ReviewRow,
  fitting: ReadonlyMap<number, number>,
) => isDecidedWrite(row) && !fitting.has(row.row);

export function remainingIn(record: ImportRecord): number {
  const { plan } = record;

  if (
    record.status !== "needs_attention" ||
    record.stopped === undefined ||
    plan === undefined
  ) {
    return 0;
  }

  return (
    plan.new +
    plan.updates -
    record.written -
    record.notWritten -
    record.filledIn -
    record.notFilledIn -
    record.keptOutcomes
  );
}

export async function checkResume(
  review: Review,
  owners: ImportOwners,
  subject: AccessSubject,
  {
    import: record,
    resume_fields: resumeFields,
    resume_replaces: replaced,
  }: Pick<FoundImport, "import" | "resume_fields" | "resume_replaces">,
): Promise<
  Refused | { outcome: "allowed"; fields: string[]; remaining: number }
> {
  const remaining = remainingIn(record);

  if (remaining <= 0 || !record.plan) {
    return refuse("import_ended");
  }

  if (resumeFields === undefined || resumeFields.length === 0) {
    return refuse("access_refused");
  }

  const matches = await review.readResumeMatches(
    record.id,
    record.plan.revision,
  );

  if (matches.outcome === "refused") {
    return matches;
  }

  const { fields } = await owners.peopleFields(subject);

  const replaceable = new Map(
    fields.flatMap((field) =>
      canReplace(field) ? [[field.key, field.kind] as const] : [],
    ),
  );

  const changed = new Set(
    replaced.flatMap(({ key, kind }) =>
      replaceable.get(key) === kind ? [] : [key],
    ),
  );

  if (changed.size > 0) {
    return {
      ...refuse("access_refused"),
      advice: cannotResumeReplacing(
        fields.flatMap(({ key, label }) => (changed.has(key) ? [label] : [])),
      ),
    };
  }

  const omitted = new Set(matches.left_out_fields);
  const needed = new Set(resumeFields.filter((key) => !omitted.has(key)));
  const used = fields.filter(({ key }) => needed.has(key));

  if (used.length === 0 || used.length !== needed.size) {
    return refuse("access_refused");
  }

  const locked = await lockedAmong(owners, subject, used);

  if (locked.length > 0) {
    return {
      ...refuse("access_refused"),
      advice: cannotResumeWithout(locked.map(({ label }) => label)),
    };
  }

  const ids = [...new Set(matches.match_ids)];

  for (let first = 0; first < ids.length; first += ROWS_AT_ONCE) {
    const batch = ids.slice(first, first + ROWS_AT_ONCE);
    const sights = await owners.sightOf(subject, batch);

    if (sights.length !== batch.length) {
      throw new Error("unexpected_failure");
    }

    if (sights.some(({ sight }) => sight !== "seen")) {
      return refuse("access_refused");
    }
  }

  return {
    outcome: "allowed",
    remaining,
    fields: matches.left_out_fields,
  };
}

interface Restoring {
  readonly restored: number;
}

interface DecidedRows {
  readonly group: (typeof writeGroups)[number];
  readonly reason: string;
}

async function areFitsSeen(
  review: Review,
  owners: Sight,
  subject: AccessSubject,
  wanted: Pick<RowsWanted, "importId" | "planRevision">,
  decided: readonly DecidedRows[],
): Promise<boolean | Refused> {
  for (const rows of decided) {
    for await (const page of reviewPages(review, owners, subject, {
      ...wanted,
      ...rows,
      afterRow: 0,
    })) {
      if (page.outcome === "refused") {
        return page;
      }

      const fits = await visibleFits(
        review,
        owners,
        subject,
        wanted,
        page.rows.flatMap((row) => (isDecidedWrite(row) ? [row.row] : [])),
      );

      if ("outcome" in fits) {
        return fits;
      }

      if (page.rows.some((row) => isWriteWithheld(row, fits))) {
        return false;
      }
    }
  }

  return true;
}

export async function visibleWrites(
  review: Review,
  owners: Sight,
  subject: AccessSubject,
  { id: importId, plan }: ImportRecord,
  fields: readonly PeopleField[],
  locked: ReadonlySet<string>,
  purpose: "preview" | "confirm" = "preview",
): Promise<
  | (Restoring & { readonly outcome: "all" | "none" })
  | (Restoring & {
      readonly outcome: "some";
      readonly omittedRows: readonly number[];
    })
  | Refused
> {
  if (plan === undefined) {
    return { outcome: "all", restored: 0 };
  }

  const wanted = { importId, planRevision: plan.revision };
  const people = new Set<string>();
  const decided: DecidedRows[] = [];
  let hidden = false;

  for (const group of writeGroups) {
    if (plan.groups[group] === 0 || (group !== "new" && plan.updates === 0)) {
      continue;
    }

    const sight = await readGroupSight(review, owners, subject, {
      ...wanted,
      group,
    });

    if (sight.outcome === "refused") {
      return sight;
    }

    hidden ||= sight.notListed > 0;

    const reasons = new Set<string>();

    for (const record of sight.visible) {
      if (isDecidedTogether(record) && record.record_id !== null) {
        people.add(record.record_id);
      } else if (record.reason_code !== null) {
        reasons.add(record.reason_code);
      }
    }

    decided.push(...[...reasons].map((reason) => ({ group, reason })));
  }

  const lacking = await lockedRestrictions(
    review,
    wanted,
    { people, rows: [] },
    fields,
    locked,
  );

  if ("outcome" in lacking) {
    return lacking;
  }

  const restored = people.size - lacking.size;

  if (!hidden) {
    const seen = await areFitsSeen(review, owners, subject, wanted, decided);

    if (seen === true) {
      return { outcome: "all", restored };
    }

    if (seen !== false) {
      return seen;
    }
  }

  let writable = false;
  const omittedRows: number[] = [];

  for (const group of writeGroups) {
    if (plan.groups[group] === 0 || (group !== "new" && plan.updates === 0)) {
      continue;
    }

    for await (const page of reviewPages(review, owners, subject, {
      ...wanted,
      group,
      afterRow: 0,
    })) {
      if (page.outcome === "refused") {
        return page;
      }

      const fits = await visibleFits(
        review,
        owners,
        subject,
        wanted,
        page.rows.flatMap((row) => (isDecidedWrite(row) ? [row.row] : [])),
      );

      if ("outcome" in fits) {
        return fits;
      }

      const lackingHere =
        group === "new"
          ? await lockedRestrictions(
              review,
              wanted,
              askedAbout(page.rows),
              fields,
              locked,
            )
          : lacking;

      if ("outcome" in lackingHere) {
        return lackingHere;
      }

      for (const row of page.rows) {
        if (
          !seesMatch(row, page.sights) ||
          !seesPeers(row, page.sights) ||
          isWriteWithheld(row, fits)
        ) {
          hidden = true;

          if (purpose === "confirm" && proposesWrite(row)) {
            omittedRows.push(row.row);
          }
        } else if (
          proposesWrite(row) &&
          blockingFields(row, fields, locked, lackingHere).length === 0
        ) {
          writable = true;
        }

        if (purpose === "preview" && hidden && writable) {
          return { outcome: "some", omittedRows, restored };
        }
      }
    }
  }

  return hidden && writable
    ? { outcome: "some", omittedRows, restored }
    : { outcome: hidden ? "none" : "all", restored };
}
