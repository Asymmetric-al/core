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

export const columnClearsSchema = z.array(
  z.object({ column: z.int().positive(), field: z.string() }),
);

type StoredClears = z.output<typeof columnClearsSchema>;

export type AlwaysUsed = "required" | "restriction";

type Fields = readonly Pick<
  PeopleField,
  "cardinality" | "key" | "kind" | "partOf" | "required"
>[];

export interface ChosenMode {
  readonly column: number;
  readonly mode: ColumnMode;
}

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

export const canReplace = ({
  kind,
  cardinality,
  partOf,
}: Pick<PeopleField, "cardinality" | "kind" | "partOf">) =>
  cardinality === "single" && partOf === undefined && SINGLE_VALUES.has(kind);

export const withModes = (
  columns: readonly ImportColumn[],
  modes: StoredModes,
  clears: StoredClears,
): ImportColumn[] =>
  columns.map((column) => {
    const fits = (each: StoredClears[number]) =>
      each.column === column.column && each.field === column.field;

    const chosen = modes.find(fits);

    return {
      ...column,
      ...(chosen !== undefined && { mode: chosen.mode }),
      ...(clears.some(fits) && { clears: true as const }),
    };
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

export const isIgnored = (column: ImportColumn, fields: Fields): boolean =>
  column.mode === "ignore" &&
  column.field !== null &&
  alwaysUsed(column, fields) === undefined;

export const isClearing = (column: ImportColumn, fields: Fields): boolean =>
  column.clears === true &&
  column.field !== null &&
  alwaysUsed(column, fields) === undefined;

const sharesField = (
  column: ImportColumn,
  columns: readonly ImportColumn[],
  fields: Fields,
) =>
  columns.some(
    (other) =>
      other.column !== column.column &&
      other.field === column.field &&
      !isIgnored(other, fields),
  );

export type NotReplaceable = "another_column" | "not_replaceable";

export function whyNotReplace(
  column: ImportColumn,
  columns: readonly ImportColumn[],
  fields: Fields,
): NotReplaceable | undefined {
  const field = fields.find(({ key }) => key === column.field);

  if (
    field === undefined ||
    !canReplace(field) ||
    alwaysUsed(column, fields) === "restriction"
  ) {
    return "not_replaceable";
  }

  return sharesField(column, columns, fields) ? "another_column" : undefined;
}

export type NotClearable = "another_column" | "not_clearable";

export function whyNotClear(
  column: ImportColumn,
  columns: readonly ImportColumn[],
  fields: Fields,
): NotClearable | undefined {
  const field = fields.find(({ key }) => key === column.field);

  if (
    field === undefined ||
    !canReplace(field) ||
    alwaysUsed(column, fields) !== undefined
  ) {
    return "not_clearable";
  }

  return sharesField(column, columns, fields) ? "another_column" : undefined;
}

export function modeOf(
  column: ImportColumn,
  columns: readonly ImportColumn[],
  fields: Fields,
): ColumnMode {
  if (isClearing(column, fields)) {
    return "fill_empty";
  }

  if (isIgnored(column, fields)) {
    return "ignore";
  }

  return column.mode === "replace" &&
    whyNotReplace(column, columns, fields) === undefined
    ? "replace"
    : "fill_empty";
}

export const chosenModes = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly ChosenMode[] =>
  columns.flatMap((column) => {
    const mode = modeOf(column, columns, fields);

    return mode === "fill_empty" ? [] : [{ column: column.column, mode }];
  });

export const replacedFields = (
  columns: readonly ImportColumn[],
  fields: Fields,
): string[] =>
  columns.flatMap((column) =>
    column.field !== null && modeOf(column, columns, fields) === "replace"
      ? [column.field]
      : [],
  );

export const clearedFields = (
  columns: readonly ImportColumn[],
  fields: Fields,
): string[] =>
  columns.flatMap((column) =>
    column.field !== null &&
    isClearing(column, fields) &&
    whyNotClear(column, columns, fields) === undefined
      ? [column.field]
      : [],
  );

export const columnsToWrite = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly ImportColumn[] =>
  columns.map((column) =>
    isClearing(column, fields) || isIgnored(column, fields)
      ? { ...column, field: null }
      : column,
  );

export const columnsToRead = (
  columns: readonly ImportColumn[],
  fields: Fields,
): readonly ImportColumn[] =>
  columns.map((column) =>
    isClearing(column, fields) ||
    (isIgnored(column, fields) && !findsPeople(column, fields))
      ? { ...column, field: null }
      : column,
  );
