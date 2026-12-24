import { z } from "zod";

export const REQUEST_FILE_BYTES = 4_000_000;

export const FILE_HEADERS = {
  name: "x-import-file-name",
  size: "x-import-file-size",
} as const;

export const FILE_EXTENSIONS = [".csv", ".tsv", ".txt"] as const;

const count = z.int().nonnegative();
const row = z.int().positive();

export const separatorSchema = z.enum([",", ";", "\t"]);

export type Separator = z.output<typeof separatorSchema>;

const statusSchema = z.enum([
  "draft",
  "checking_file",
  "ready_to_review",
  "importing",
  "done",
  "needs_attention",
]);

export const kindsAnswer = z.object({
  kinds: z.array(z.object({ kind: z.string(), label: z.string() })),
});

export type KindsAnswer = z.output<typeof kindsAnswer>;

export const savedAnswer = z.object({ importId: z.guid(), revision: row });

export type SavedAnswer = z.output<typeof savedAnswer>;

const mappingSchema = z.object({
  headerRow: row,
  separator: separatorSchema,
  confirmed: z.boolean(),
  columns: z.array(
    z.object({
      column: row,
      header: z.string(),
      empty: z.boolean(),
      proposed: z.string().nullable(),
      field: z.string().nullable(),
    }),
  ),
});

export const importAnswer = z.object({
  id: z.guid(),
  hidden: z.boolean(),
  name: z.string().nullable(),
  kind: z.string(),
  status: z.object({ code: statusSchema, label: z.string() }),
  revision: row,
  confirmed: z.boolean(),
  plan: z
    .object({ revision: row, rows: count, new: count, needsFixing: count })
    .nullable(),
  outcomes: z.object({ written: count, notWritten: count }),
  confirm: z.string().nullable(),
  notice: z.string().nullable(),
  prepared: z
    .object({
      file: z.object({ name: z.string().nullable() }).nullable(),
      mapping: mappingSchema.nullable(),
      fields: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          required: z.boolean(),
        }),
      ),
    })
    .nullable(),
});

export type ImportAnswer = z.output<typeof importAnswer>;

export const fileStartAnswer = z.object({
  separator: separatorSchema.nullable(),
  rows: z.array(
    z.object({ row, cells: z.array(z.string()).nullable(), count }),
  ),
});

export type FileStartAnswer = z.output<typeof fileStartAnswer>;

export const problemsAnswer = z.object({
  rows: z.array(
    z.object({
      row,
      problems: z.array(
        z.object({
          column: row,
          field: z.string().nullable(),
          happened: z.string(),
          nextStep: z.string(),
        }),
      ),
    }),
  ),
  nextAfterRow: row.nullable(),
});

export type ProblemsAnswer = z.output<typeof problemsAnswer>;

export const outcomesAnswer = z.object({
  rows: z.array(
    z.object({
      row,
      happened: z.string(),
      nextStep: z.string().nullable(),
    }),
  ),
  nextAfterRow: row.nullable(),
});

export type OutcomesAnswer = z.output<typeof outcomesAnswer>;

export const refusalAnswer = z.object({
  error: z.string(),
  code: z.string(),
  nextStep: z.string(),
});

export type RefusalAnswer = z.output<typeof refusalAnswer>;
