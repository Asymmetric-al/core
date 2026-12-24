import type { ImportStagedPlan } from "@asym/lib/import/text";
import { z } from "zod";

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

const planSchema = z.object({
  schemaVersion: z.literal(2),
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
      z.object({ column: z.int().positive(), field: z.string().nullable() }),
    ),
  }),
  excludedRows: z.array(z.int().positive()),
  revisions: z.object({ catalog: z.string(), policy: z.string() }),
  requiredFields: z.array(z.string()),
  rowCount: z.int().nonnegative(),
});

export const parseStoredPlan = (
  content: string,
): ImportStagedPlan | undefined =>
  planSchema.safeParse(JSON.parse(content)).data;
