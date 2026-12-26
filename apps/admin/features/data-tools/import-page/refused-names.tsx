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
  const present = refusalOf(error)?.present;

  if (present === undefined || "choice" in present) {
    return null;
  }

  const { columns = [], fields = [] } = present;

  const names = columns.map((number) => {
    const found = mapping?.columns.find(({ column }) => column === number);

    return found === undefined ? columnName(number) : nameOf(found);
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
