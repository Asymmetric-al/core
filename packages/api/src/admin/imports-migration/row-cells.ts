import type { PeopleField, RecordSight } from "./import-owners";
import { columnName } from "./import-words";
import type { ReviewRow } from "./review-records";

export const PAGE_ROWS = 100;

export type KnownFields = ReadonlyMap<string, PeopleField>;

type Cells = ReviewRow["cells"];

export const joined = (
  values: readonly { readonly field: string | null; readonly value: string }[],
  key: string,
) => {
  const found = values.flatMap(({ field, value }) =>
    field === key ? [value] : [],
  );

  return found.length === 0 ? undefined : found.join(", ");
};

export const cellLabels =
  (fields: KnownFields, hidden: ReadonlySet<number>) =>
  (field: string | null, column: number) =>
    (field === null || hidden.has(column)
      ? undefined
      : fields.get(field)?.label) ?? columnName(column);

export const hiddenFieldsIn = (
  cells: Cells,
  hidden: ReadonlySet<number>,
): ReadonlySet<string> =>
  new Set(
    cells.flatMap(({ field, column }) =>
      field !== null && hidden.has(column) ? [field] : [],
    ),
  );

export function shownCells(
  cells: Cells,
  fields: KnownFields,
  hidden: ReadonlySet<number>,
) {
  const labelOf = cellLabels(fields, hidden);

  return cells
    .filter(({ column }) => !hidden.has(column))
    .map(({ field, column, value }) => ({
      column,
      label: labelOf(field, column),
      value,
    }));
}

export const asksForNoContact = (sight: RecordSight | undefined) =>
  sight?.sight === "seen" && sight.doNotContact === true;
