import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type { ImportChunkRows } from "./import-job-records";
import type { ImportOwners, PeopleField, RowReason } from "./import-owners";
import { hasSomethingToWrite, partIdentity } from "./row-writes";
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
    !hasSomethingToWrite(use, row, isNew ? undefined : row.changes)
    ? "fields_not_editable"
    : undefined;
}
