import { z } from "zod";

import { COLUMN_MODES } from "./column-labels";
import type { ColumnMode } from "./column-labels";
import { restrictionFor, restrictionKeys } from "./column-use";
import type { PeopleField, PeopleFieldKind } from "./import-owners";
import type { ImportColumn } from "./import-records";

export const columnModesSchema = z.array(
  z.object({
    column: z.int().positive(),
    field: z.string(),
    mode: z.enum(COLUMN_MODES),
  }),
);

type StoredModes = z.output<typeof columnModesSchema>;

export type AlwaysUsed = "required" | "restriction";

type Fields = readonly Pick<PeopleField, "key" | "kind" | "required">[];

const IDENTIFYING: ReadonlySet<PeopleFieldKind> = new Set([
  "email",
  "source_id",
]);

const SINGLE_VALUES: ReadonlySet<PeopleFieldKind> = new Set([
  "date",
  "option",
  "text",
  "yes_no",
]);

export const canReplace = ({ kind, cardinality, partOf }: PeopleField) =>
  cardinality === "single" && partOf === undefined && SINGLE_VALUES.has(kind);

export const withModes = (
  columns: readonly ImportColumn[],
  modes: StoredModes,
): ImportColumn[] =>
  columns.map((column) => {
    const chosen = modes.find(
      ({ column: number, field }) =>
        number === column.column && field === column.field,
    );

    return chosen === undefined ? column : { ...column, mode: chosen.mode };
  });

export function alwaysUsed(
  column: ImportColumn,
  fields: Fields,
): AlwaysUsed | undefined {
  if (restrictionFor(column, restrictionKeys(fields)) !== undefined) {
    return "restriction";
  }

  return fields.some(({ key, required }) => required && key === column.field)
    ? "required"
    : undefined;
}

export const findsPeople = (
  { field }: Pick<ImportColumn, "field">,
  fields: Fields,
): boolean =>
  fields.some(({ key, kind }) => key === field && IDENTIFYING.has(kind));

export const modeOf = (column: ImportColumn, fields: Fields): ColumnMode =>
  column.mode === "ignore" &&
  column.field !== null &&
  alwaysUsed(column, fields) === undefined
    ? "ignore"
    : "fill_empty";

export const ignoredColumns = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly number[] =>
  columns.flatMap((column) =>
    modeOf(column, fields) === "ignore" ? [column.column] : [],
  );

export const columnsToWrite = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly ImportColumn[] =>
  columns.map((column) =>
    modeOf(column, fields) === "ignore" ? { ...column, field: null } : column,
  );

export const columnsToRead = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly ImportColumn[] =>
  columns.map((column) =>
    modeOf(column, fields) === "ignore" && !findsPeople(column, fields)
      ? { ...column, field: null }
      : column,
  );
