import { columnReference } from "@asym/api/admin/imports-migration/column-labels";
import {
  aboutColumns,
  aboutFields,
  columnName,
} from "@asym/api/admin/imports-migration/import-words";

import { nameOf } from "./column-decisions";
import { refusalOf } from "./import-api";
import type { Mapping } from "./kept-step";

export function RefusedNames({
  error,
  mapping,
}: {
  error: Error | null;
  mapping: Mapping | null | undefined;
}) {
  const refusal = refusalOf(error);
  const present = refusal?.present;

  if (present === undefined || "choice" in present || "changedAt" in present) {
    return null;
  }

  const { columns = [], fields = [] } = present;

  const names = columns.map((number) => {
    const found = mapping?.columns.find(({ column }) => column === number);

    const name = found === undefined ? columnName(number) : nameOf(found);

    return refusal?.code === "restriction_repeated"
      ? columnReference(number, name)
      : name;
  });

  return (
    <>
      {names.length === 0 ? null : (
        <p className="wrap-anywhere">{aboutColumns(names)}</p>
      )}
      {fields.length === 0 ? null : (
        <p className="wrap-anywhere">{aboutFields(fields)}</p>
      )}
    </>
  );
}
