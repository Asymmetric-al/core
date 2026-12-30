import { CELL_RULES_VERSION } from "@asym/lib/import/cells";
import type { ImportStagedPlan } from "@asym/lib/import/text";
import { z } from "zod";

import { COLUMN_MODES } from "./column-labels";
import type { ChosenMode } from "./column-modes";
import { columnUseSchema } from "./column-use";
import type { ColumnUse } from "./column-use";
import { rulesSchema } from "./column-schemas";
import { SEPARATORS } from "./import-records";

const fieldSchema = z.object({
  key: z.string(),
  cardinality: z.enum(["single", "multiple"]),
  kind: z.string(),
});

const targetSchema = z.looseObject({
  id: z.string(),
  version: z.string(),
  purpose: z.string(),
  fields: z.array(fieldSchema),
});

const planFields = {
  parserVersion: z.string(),
  sourceRef: z.string(),
  sourceDigest: z.string(),
  headerRow: z.int().positive(),
  target: z.custom<ImportStagedPlan["target"]>(
    (value) => targetSchema.safeParse(value).success,
  ),
  mapping: z.object({
    version: z.string(),
    columns: z.array(
      z.object({
        column: z.int().positive(),
        field: z.string().nullable(),
        rules: rulesSchema.optional(),
      }),
    ),
  }),
  excludedRows: z.array(z.int().positive()),
  revisions: z.object({ catalog: z.string(), policy: z.string() }),
  requiredFields: z.array(z.string()),
  rowCount: z.int().nonnegative(),
};

const formatSchema = z.union([
  z.object({
    encoding: z.enum(["utf-8", "utf-16le", "utf-16be", "windows-1252"]),
    separator: z.enum(SEPARATORS),
    sheet: z.undefined().optional(),
  }),
  z.object({
    encoding: z.undefined().optional(),
    separator: z.undefined().optional(),
    sheet: z.object({ ordinal: z.int().positive(), name: z.string() }),
  }),
]);

const planSchema = z
  .object({
    schemaVersion: z.literal(3),
    rulesVersion: z.literal(CELL_RULES_VERSION),
    ...planFields,
    decisionsFrom: z.int().positive().nullable(),
  })
  .and(formatSchema)
  .transform(({ decisionsFrom: _, rulesVersion: __, ...plan }) => ({
    ...plan,
    schemaVersion: 2 as const,
  }));

export const storedPlan = (
  plan: ImportStagedPlan,
  decisionsFrom: number | null,
  use: ColumnUse,
  columnModes: readonly ChosenMode[] = [],
  hasEdits = false,
): string =>
  JSON.stringify({
    ...plan,
    schemaVersion: 3,
    rulesVersion: CELL_RULES_VERSION,
    decisionsFrom,
    ...(hasEdits && { hasEdits }),
    ...(columnModes.length > 0 && { columnModes }),
    use,
  });

const editedPlanSchema = z.object({
  sourceRef: z.string(),
  sourceDigest: z.string(),
});

export const editedStoredPlan = (content: string) =>
  editedPlanSchema.safeParse(JSON.parse(content)).data;

const modesSchema = z.object({
  columnModes: z
    .array(z.object({ column: z.int().positive(), mode: z.enum(COLUMN_MODES) }))
    .default([]),
});

export const modesInPlan = (content: string): readonly ChosenMode[] =>
  modesSchema.parse(JSON.parse(content)).columnModes;

const clearsSchema = z.object({
  use: columnUseSchema.pick({ clear: true }).optional(),
});

export const clearsInPlan = (content: string): readonly string[] =>
  clearsSchema.parse(JSON.parse(content)).use?.clear ?? [];

export const currentStoredPlan = (
  content: string,
  sourceDigest?: string,
): ImportStagedPlan | undefined => {
  const plan = z.looseObject({}).safeParse(JSON.parse(content)).data;

  return planSchema.safeParse(
    sourceDigest === undefined ? plan : { ...plan, sourceDigest },
  ).data;
};
