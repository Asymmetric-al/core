import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type { ImportChunkRows } from "./import-job-records";
import type { ImportOwners, PeopleField, RowReason } from "./import-owners";
import type { ImportRecord } from "./import-records";
import { readGroupSight, reviewPages, seesMatch } from "./record-sight";
import type { createReviewRecords, ReviewRow } from "./review-records";
import type { Refused } from "./source-binding-ports";
import {
  hasSomethingToWrite,
  partIdentity,
  restrictionsOf,
} from "./row-writes";
import type { KnownWrites } from "./write-gate";

export type FieldRights = Pick<ImportOwners, "mayEditFields">;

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

export function whyNotWritten(
  { use, required_fields: required }: ImportChunkRows,
  row: ImportChunkRows["rows"][number],
  known: KnownWrites,
  identity: string,
): RowReason | undefined {
  const { withheld } = row;
  const isNew = row.planned === "new";

  if (withheld.length === 0 || (isNew && known.size > 0)) {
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

  if (known.size > 0) {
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

const proposesWrite = ({ group, changes }: ReviewRow) =>
  group === "new" ||
  ((group === "fill_in" || group === "kept") &&
    changes?.some(({ kept }) => !kept) === true);

export function blockingFields(
  row: ReviewRow,
  fields: readonly PeopleField[],
  locked: ReadonlySet<string>,
): readonly string[] {
  if (locked.size === 0 || !proposesWrite(row)) {
    return [];
  }

  const values = row.cells.flatMap(({ field, value }) =>
    field === null || value.trim() === "" ? [] : [{ field, value }],
  );

  const without = values.flatMap(({ field }) =>
    locked.has(field) ? [field] : [],
  );

  if (without.length === 0) {
    return [];
  }

  const use = { fields: [...fields] };

  const restrictions = restrictionsOf(use, values).filter((key) =>
    locked.has(key),
  );

  if (restrictions.length > 0) {
    return restrictions;
  }

  const remains = hasSomethingToWrite(
    use,
    {
      effects: values.filter(({ field }) => !locked.has(field)),
      householdRows: row.household_rows,
    },
    row.group === "new" ? undefined : (row.changes ?? []),
  );

  if (remains) {
    return [];
  }

  const blocked =
    row.changes?.flatMap(({ field, kept }) =>
      !kept && locked.has(field) ? [field] : [],
    ) ?? [];

  return blocked.length === 0 ? without : blocked;
}

export async function visibleWrites(
  review: ReturnType<typeof createReviewRecords>,
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  subject: AccessSubject,
  { id: importId, plan }: ImportRecord,
  fields: readonly PeopleField[],
  locked: ReadonlySet<string>,
): Promise<{ readonly outcome: "all" | "some" | "none" } | Refused> {
  if (plan === undefined || plan.updates === 0) {
    return { outcome: "all" };
  }

  const wanted = { importId, planRevision: plan.revision };

  const anyVisibleWrite = async (): Promise<
    { readonly outcome: "some" | "none" } | Refused
  > => {
    for (const group of writeGroups) {
      if (plan.groups[group] === 0) {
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

        if (
          page.rows.some(
            (row) =>
              seesMatch(row, page.sights) &&
              proposesWrite(row) &&
              blockingFields(row, fields, locked).length === 0,
          )
        ) {
          return { outcome: "some" };
        }
      }
    }

    return { outcome: "none" };
  };

  for (const group of ["fill_in", "kept"] as const) {
    if (plan.groups[group] === 0) {
      continue;
    }

    const sight = await readGroupSight(review, owners, subject, {
      ...wanted,
      group,
    });

    if (sight.outcome === "refused") {
      return sight;
    }

    if (sight.notListed > 0) {
      return await anyVisibleWrite();
    }
  }

  return { outcome: "all" };
}
