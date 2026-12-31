import { z } from "zod";

import { isNo, isYes } from "./column-labels";
import { templateKey } from "./column-matcher";
import { PEOPLE_FIELD_KINDS } from "./import-owners";
import type { PeopleField, PeopleFieldKind } from "./import-owners";
import type { FileRestrictions } from "./import-file-records";
import type { ImportColumn, ImportMapping } from "./import-records";

const ADDRESS_KINDS: ReadonlySet<PeopleFieldKind> = new Set([
  "address",
  "postal_code",
]);

const FLAG_KINDS: ReadonlySet<PeopleFieldKind> = new Set([
  "makes_primary",
  "makes_current",
  "restriction",
]);

type Reading =
  | "date"
  | "email"
  | "option"
  | "phone"
  | "postal_code"
  | "source_id"
  | "text"
  | "yes_no";

const READ_AS: Readonly<Record<PeopleFieldKind, Reading>> = {
  address: "text",
  date: "date",
  email: "email",
  household_id: "source_id",
  household_person: "text",
  list: "text",
  makes_current: "yes_no",
  makes_primary: "yes_no",
  opt_in_date: "date",
  option: "option",
  phone: "phone",
  postal_code: "postal_code",
  restriction: "yes_no",
  source_id: "source_id",
  tag: "text",
  text: "text",
  yes_no: "yes_no",
};

export const readAs = (kind: PeopleFieldKind): Reading => READ_AS[kind];

export const DEFAULT_ADDRESS = "address";

export const isAddressKind = (kind: PeopleFieldKind): boolean =>
  ADDRESS_KINDS.has(kind);

export { isYes } from "./column-labels";

const usedFieldSchema = z.object({
  key: z.string(),
  kind: z.enum(PEOPLE_FIELD_KINDS),
  partOf: z.string().optional(),
});

export const columnUseSchema = z.object({
  replace: z.array(z.string().min(1)).optional(),
  clear: z.array(z.string().min(1)).optional(),
  fromAddressService: z.boolean(),
  fields: z.array(usedFieldSchema),
});

export type ColumnUse = Readonly<z.output<typeof columnUseSchema>>;

export type UsedField = Pick<PeopleField, "key" | "kind" | "partOf">;

export function restrictionKeys(fields: readonly UsedField[]) {
  const keys = new Set(
    fields.flatMap(({ key, kind }) => (kind === "restriction" ? [key] : [])),
  );

  const headers = new Map([...keys].map((key) => [templateKey(key), key]));

  return {
    has: (key: string) => keys.has(key),
    fromHeader: (header: string) => headers.get(templateKey(header)),
  };
}

export function restrictionFor(
  column: Pick<ImportColumn, "header" | "restrictionField" | "field"> & {
    readonly empty?: boolean;
  },
  keys: ReturnType<typeof restrictionKeys>,
): string | undefined {
  if (column.empty) {
    return undefined;
  }

  if (column.restrictionField !== undefined) {
    return column.restrictionField;
  }

  const key = keys.fromHeader(column.header);

  if (key !== undefined) {
    return key;
  }

  return column.field !== null && keys.has(column.field)
    ? column.field
    : undefined;
}

export function hiddenColumns(
  columns: readonly ImportColumn[],
  fields: readonly UsedField[],
  locked: ReadonlySet<string>,
): ReadonlySet<number> {
  const restrictions = restrictionKeys(fields);

  return new Set(
    columns.flatMap((column) => {
      const restriction = restrictionFor(column, restrictions);

      return restriction !== undefined &&
        (!restrictions.has(restriction) || locked.has(restriction))
        ? [column.column]
        : [];
    }),
  );
}

export interface ShownReading {
  readonly separator: string | null;
  readonly sheet: number | null;
  readonly columnsNamed: (heading: string) => readonly number[];
}

const readingOf = (mapping: ImportMapping | null): ShownReading => ({
  separator: mapping?.separator ?? null,
  sheet: mapping?.sheet?.ordinal ?? null,
  columnsNamed: (heading) =>
    mapping?.columns.flatMap(({ column, header }) =>
      templateKey(header) === heading ? [column] : [],
    ) ?? [],
});

export function fileVisibility(
  mapping: ImportMapping | null,
  history: FileRestrictions,
  fields: readonly UsedField[],
  locked: ReadonlySet<string>,
  shown = readingOf(mapping),
) {
  const keys = restrictionKeys(fields);
  const columns = mapping?.columns ?? [];
  const own = hiddenColumns(columns, fields, locked);
  const { separator, sheet } = readingOf(mapping);

  const closed = [
    ...history.filter(({ field }) => !keys.has(field) || locked.has(field)),
    ...columns.flatMap(({ column, header }) =>
      own.has(column) ? [{ column, header, separator, sheet }] : [],
    ),
  ];

  const all = closed.some((prior) => prior.separator !== shown.separator);

  const hidden = new Set(
    all
      ? columns.map(({ column }) => column)
      : closed.flatMap((prior) =>
          prior.sheet === shown.sheet
            ? [prior.column]
            : shown.columnsNamed(templateKey(prior.header)),
        ),
  );

  return { all, hidden };
}

export const detailOf = ({ key, kind, partOf }: UsedField): string =>
  partOf ?? (isAddressKind(kind) ? DEFAULT_ADDRESS : key);

export const addressColumns = (
  columns: readonly Pick<ImportColumn, "column" | "field">[],
  fields: readonly UsedField[],
): ReadonlySet<number> => {
  const keys = new Set(
    fields.flatMap(({ key, kind }) => (isAddressKind(kind) ? [key] : [])),
  );

  return new Set(
    columns.flatMap(({ column, field }) =>
      field !== null && keys.has(field) ? [column] : [],
    ),
  );
};

export function columnUseOf(
  columns: readonly ImportColumn[],
  fields: readonly UsedField[],
): ColumnUse | undefined {
  const addresses = addressColumns(columns, fields);
  const matched = new Set(columns.map(({ field }) => field));

  const answers = new Set(
    columns.flatMap(({ column, fromAddressService }) =>
      addresses.has(column) ? [fromAddressService] : [],
    ),
  );

  return answers.has(undefined)
    ? undefined
    : {
        fromAddressService: answers.has(true),
        fields: fields.flatMap(({ key, kind, partOf }) =>
          matched.has(key) ? [{ key, kind, partOf }] : [],
        ),
      };
}

const typed = (value: string) => value.trim() !== "";

export const unclearFlags = (
  { fields }: ColumnUse,
  values: readonly { readonly field: string; readonly value: string }[],
): readonly string[] => {
  const flags = new Set(
    fields.flatMap(({ key, kind }) => (FLAG_KINDS.has(kind) ? [key] : [])),
  );

  return values.flatMap(({ field, value }) =>
    flags.has(field) && typed(value) && !isYes(value) && !isNo(value)
      ? [field]
      : [],
  );
};

const hasValueOf =
  (isWanted: (kind: PeopleFieldKind) => boolean) =>
  (
    { fields }: ColumnUse,
    values: readonly { readonly field: string; readonly value: string }[],
  ): boolean => {
    const keys = new Set(
      fields.flatMap(({ key, kind }) => (isWanted(kind) ? [key] : [])),
    );

    return values.some(({ field, value }) => keys.has(field) && typed(value));
  };

export const hasAddress = hasValueOf(isAddressKind);

export const hasEmail = hasValueOf((kind) => kind === "email");
