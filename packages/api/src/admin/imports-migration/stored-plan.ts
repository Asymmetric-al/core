import type { ImportStagedPlan } from "@asym/lib/import/text";
import { z } from "zod";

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
  encoding: z.enum(["utf-8", "utf-16le", "utf-16be", "windows-1252"]),
  separator: z.enum(SEPARATORS),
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

const planSchema = z.union([
  z.object({ schemaVersion: z.literal(2), ...planFields }),
  z
    .object({
      schemaVersion: z.literal(3),
      ...planFields,
      decisionsFrom: z.int().positive().nullable(),
    })
    .transform(({ decisionsFrom: _, ...plan }) => ({
      ...plan,
      schemaVersion: 2 as const,
    })),
]);

export const storedPlan = (
  plan: ImportStagedPlan,
  decisionsFrom: number | null,
): string => JSON.stringify({ ...plan, schemaVersion: 3, decisionsFrom });

export const parseStoredPlan = (
  content: string,
): ImportStagedPlan | undefined =>
  planSchema.safeParse(JSON.parse(content)).data;
