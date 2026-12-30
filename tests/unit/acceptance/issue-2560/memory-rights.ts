import type { Json } from "@asym/database/types";
import { z } from "zod";

export interface LeftOutField {
  readonly field_key: string;
  readonly reason_code: "confirmer_cannot_edit" | "right_ended";
  readonly first_row: number | null;
}

const planSchema = z.object({
  requiredFields: z.array(z.string()),
  columnModes: z
    .array(z.object({ column: z.number(), mode: z.string() }))
    .default([]),
  mapping: z.object({
    columns: z.array(
      z.object({ column: z.number(), field: z.string().nullable() }),
    ),
  }),
  use: z.object({
    clear: z.array(z.string()).default([]),
    fields: z.array(z.object({ key: z.string(), kind: z.string() })),
  }),
});

const named = z.looseObject({ field: z.string() });

const stagedSchema = z.object({
  effects: z.array(
    z.object({
      field: z.string(),
      value: z.string(),
      date: z.string().optional(),
      country: z.string().optional(),
    }),
  ),
  restrictions: z.array(z.string()).optional(),
});

const contentOf = (content: string) => planSchema.parse(JSON.parse(content));

export const mappedFieldsIn = (content: string) => {
  const { columnModes, mapping } = contentOf(content);

  const ignored = new Set(
    columnModes
      .filter(({ mode }) => mode === "ignore")
      .map(({ column }) => column),
  );

  return [
    ...new Set(
      mapping.columns.flatMap(({ column, field }) =>
        field === null || ignored.has(column) ? [] : [field],
      ),
    ),
  ];
};

export const requiredIn = (content: string) =>
  contentOf(content).requiredFields;

export const sourceFieldsIn = (content: string) =>
  contentOf(content).use.fields.flatMap(({ key, kind }) =>
    kind === "source_id" ? [key] : [],
  );

export function omittedIdentifiers(
  content: string,
  leftOut: ReadonlyMap<string, LeftOutField>,
) {
  const first = new Map<string, number | null>();

  for (const { key, kind } of contentOf(content).use.fields) {
    const left = leftOut.get(key);

    if (!left || (kind !== "source_id" && kind !== "email")) {
      continue;
    }

    const prior = first.get(kind);

    if (
      prior === undefined ||
      (prior !== null && (left.first_row === null || left.first_row < prior))
    ) {
      first.set(kind, left.first_row);
    }
  }

  return Object.fromEntries(first);
}

export function sameFieldsAtConfirm(
  stored: ReadonlyMap<string, LeftOutField>,
  given: Json | undefined,
): boolean {
  const shown = z.array(z.string()).safeParse(given);

  if (!shown.success) {
    return false;
  }

  const locked = [...stored.values()].filter(
    (entry) => entry.reason_code === "confirmer_cannot_edit",
  );

  return (
    shown.data.length === locked.length &&
    locked.every((entry) => shown.data.includes(entry.field_key))
  );
}

export function leftOutAtConfirm(
  content: string,
  given: Json | undefined,
): ReadonlyMap<string, LeftOutField> | undefined {
  const keys = z.array(z.string()).parse(given ?? []);

  const { mapping, use } = contentOf(content);

  const mapped = new Set([
    ...mapping.columns.map(({ field }) => field),
    ...use.clear,
  ]);

  return new Set(keys).size !== keys.length ||
    keys.some((key) => !mapped.has(key))
    ? undefined
    : new Map(
        keys.map((key) => [
          key,
          {
            field_key: key,
            reason_code: "confirmer_cannot_edit",
            first_row: null,
          },
        ]),
      );
}

interface Staged {
  readonly content: unknown;
  readonly planned: string;
  readonly changes?: Json | undefined;
}

const restrictionsOf = (content: string, staged: unknown) => {
  const { effects, restrictions } = stagedSchema.parse(staged);

  const keys = new Set(
    contentOf(content).use.fields.flatMap(({ key, kind }) =>
      kind === "restriction" ? [key] : [],
    ),
  );

  return (
    restrictions ??
    effects.flatMap(({ field }) => (keys.has(field) ? [field] : []))
  );
};

export function strippedRow(
  content: string,
  leftOut: ReadonlyMap<string, LeftOutField>,
  staged: unknown,
) {
  const { effects } = stagedSchema.parse(staged);
  const isLeftOut = (field: string) => leftOut.has(field);

  return {
    effects: effects.filter(({ field }) => !isLeftOut(field)),
    withheld: [...new Set(effects.map(({ field }) => field))].filter(isLeftOut),
    withheld_restrictions: restrictionsOf(content, staged).filter(isLeftOut),
  };
}

const NOT_ALONE = new Set([
  "makes_current",
  "makes_primary",
  "restriction",
  "source_id",
]);

export function isWritable(
  content: string,
  leftOut: ReadonlySet<string>,
  { content: staged, planned, changes }: Staged,
  householdRows: number,
) {
  const { effects } = stagedSchema.parse(staged);
  const restrictions = restrictionsOf(content, staged);
  const { requiredFields, use } = contentOf(content);
  const kinds = new Map(use.fields.map(({ key, kind }) => [key, kind]));
  const given = effects.map(({ field }) => field);

  const leavesOutClear =
    planned !== "new" && use.clear.some((field) => leftOut.has(field));

  if (!leavesOutClear && !given.some((field) => leftOut.has(field))) {
    return true;
  }

  if (restrictions.some((field) => leftOut.has(field))) {
    return false;
  }

  const hasSecond = given.some(
    (field) => !leftOut.has(field) && kinds.get(field) === "household_person",
  );

  const usable = (field: string) =>
    !leftOut.has(field) &&
    (kinds.get(field) !== "household_id" || hasSecond || householdRows > 1);

  if (planned !== "new") {
    return changed
      .parse(changes ?? [])
      .some(({ field, kept }) => !kept && usable(field));
  }

  return (
    !requiredFields.some((key) => leftOut.has(key) && given.includes(key)) &&
    (restrictions.length > 0 ||
      given.some(
        (field) => usable(field) && !NOT_ALONE.has(kinds.get(field) ?? ""),
      ))
  );
}

const changed = z.array(
  named.extend({
    kept: z.boolean(),
    replaces: z.boolean().optional(),
    clears: z.boolean().optional(),
  }),
);

export function strippedChanges(
  leftOut: ReadonlyMap<string, LeftOutField>,
  given: Json | undefined,
) {
  const changes = changed.parse(given ?? []);

  return {
    changes: changes.filter(({ field }) => !leftOut.has(field)),
    withheld_changes: changes.flatMap(({ field, kept }) =>
      !kept && leftOut.has(field) ? [field] : [],
    ),
    withheld_replacements: changes.flatMap(({ field, kept, replaces }) =>
      !kept && replaces === true && leftOut.has(field) ? [field] : [],
    ),
  };
}

export const firstRowWith = (
  rows: readonly {
    readonly content: {
      readonly ordinal: number;
      readonly effects: readonly unknown[];
    };
    readonly changes?: Json | undefined;
  }[],
  key: string,
) =>
  rows
    .flatMap(({ content: { effects, ordinal }, changes }) =>
      z
        .array(named)
        .parse(effects)
        .some(({ field }) => field === key) ||
      changed
        .parse(changes ?? [])
        .some(({ field, clears }) => field === key && clears === true)
        ? [ordinal]
        : [],
    )
    .sort((left, right) => left - right)[0];
