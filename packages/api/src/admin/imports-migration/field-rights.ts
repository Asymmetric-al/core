import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type { ImportChunkRows } from "./import-job-records";
import type { ImportOwners, PeopleField, RowReason } from "./import-owners";
import { hasSomethingToWrite } from "./row-writes";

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
): RowReason | undefined {
  const { withheld, restricted } = row;

  if (restricted) {
    return "restriction_not_saved";
  }

  if (withheld.length === 0) {
    return undefined;
  }

  const isNew = row.planned === "new";
  const lacksRequired = isNew && required.some((key) => withheld.includes(key));

  return lacksRequired ||
    !hasSomethingToWrite(use, row, isNew ? undefined : row.changes)
    ? "fields_not_editable"
    : undefined;
}
