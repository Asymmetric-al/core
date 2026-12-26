import type { Json } from "@asym/database/types";
import { z } from "zod";

export interface LeftOutField {
  readonly field_key: string;
  readonly reason_code: "confirmer_cannot_edit" | "right_ended";
  readonly first_row: number | null;
}

const planSchema = z.object({
  requiredFields: z.array(z.string()),
  mapping: z.object({
    columns: z.array(z.object({ field: z.string().nullable() })),
  }),
  use: z.object({
    fields: z.array(z.object({ key: z.string(), kind: z.string() })),
  }),
});

const named = z.looseObject({ field: z.string() });
const valued = named.extend({ value: z.string() });

const YES = new Set(["yes", "y", "true", "1", "x"]);

const contentOf = (content: string) => planSchema.parse(JSON.parse(content));

const filled = (effects: readonly unknown[]) =>
  z
    .array(valued)
    .parse(effects)
    .filter(({ value }) => value.trim() !== "");

export const requiredIn = (content: string) =>
  contentOf(content).requiredFields;

export const sourceFieldsIn = (content: string) =>
  contentOf(content).use.fields.flatMap(({ key, kind }) =>
    kind === "source_id" ? [key] : [],
  );

export function leftOutAtConfirm(
  content: string,
  given: Json | undefined,
): ReadonlyMap<string, LeftOutField> | undefined {
  const keys = z.array(z.string()).parse(given ?? []);

  const mapped = new Set(
    contentOf(content).mapping.columns.map(({ field }) => field),
  );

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

export function strippedRow(
  content: string,
  leftOut: ReadonlyMap<string, LeftOutField>,
  effects: readonly unknown[],
) {
  const kinds = new Map(
    contentOf(content).use.fields.map(({ key, kind }) => [key, kind]),
  );

  const withheld = filled(effects).filter(({ field }) => leftOut.has(field));

  return {
    effects: effects.filter(
      (effect) => !leftOut.has(named.parse(effect).field),
    ),
    withheld: [...new Set(withheld.map(({ field }) => field))],
    restricted: withheld.some(
      ({ field, value }) =>
        kinds.get(field) === "restriction" &&
        YES.has(value.trim().toLowerCase()),
    ),
  };
}

export const strippedChanges = (
  leftOut: ReadonlyMap<string, LeftOutField>,
  changes: Json | undefined,
) =>
  z
    .array(named)
    .parse(changes ?? [])
    .filter(({ field }) => !leftOut.has(field));

export const firstRowWith = (
  rows: readonly {
    readonly ordinal: number;
    readonly effects: readonly unknown[];
  }[],
  key: string,
) =>
  rows
    .flatMap(({ effects, ordinal }) =>
      filled(effects).some(({ field }) => field === key) ? [ordinal] : [],
    )
    .sort((left, right) => left - right)[0];
