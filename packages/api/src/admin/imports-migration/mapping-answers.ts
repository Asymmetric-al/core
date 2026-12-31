import { z } from "zod";

export const MAPPING_NAME_LIMIT = 120;

const OVER_LIMIT = new RegExp(`.{${MAPPING_NAME_LIMIT + 1}}`, "su");
export const exceedsMappingLimit = (name: string) => OVER_LIMIT.test(name);

const edit = z.strictObject({
  mappingId: z.guid(),
  sequence: z.int32().nonnegative(),
  version: z.int32().positive(),
});

export const changeRequest = edit.extend({
  operationId: z.guid(),
  activity: z.enum(["renamed", "deleted"]),
  name: z.string(),
});

const row = z.strictObject({
  source: z.string().nullable(),
  name: z.string().nullable(),
  by: z.string().nullable(),
  when: z.string(),
  edit: edit.nullable(),
});

export const mappingsAnswer = z.strictObject({
  any: z.boolean(),
  total: z.int().nonnegative(),
  page: z.int().positive(),
  pageSize: z.int().positive(),
  mappings: z.array(row),
});

export const changedAnswer = z.strictObject({ saved: z.literal(true) });

export type ChangedMapping = z.output<typeof changeRequest>;

export type MappingRow = z.output<typeof row>;

export type MappingsAnswer = z.output<typeof mappingsAnswer>;
