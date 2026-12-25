import { z } from "zod";

export const PART_BYTES = 1_000_000;

export const SEARCH_HEADER = "x-import-search";

export const ENDS_THE_UPLOAD = [
  "changed_elsewhere",
  "file_incomplete",
  "file_too_large",
  "upload_out_of_date",
] as const;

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

export const uploadAnswer = savedAnswer.extend({
  uploadId: z.guid(),
  receivedBytes: count,
  finished: z.boolean(),
});

export type UploadAnswer = z.output<typeof uploadAnswer>;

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

export const groupSchema = z.enum([
  "needs_fixing",
  "needs_decision",
  "new",
  "fill_in",
  "no_change",
  "kept",
  "left_out",
  "held",
]);

const offeredSchema = z.object({
  choice: z.enum(["add_as_new", "use_match", "leave_out"]),
  label: z.string(),
});

const decisionSchema = offeredSchema.extend({ id: row });

const adviceSchema = z.object({ happened: z.string(), nextStep: z.string() });

const fileSchema = z.object({
  id: z.guid(),
  name: z.string().nullable(),
  state: z.enum([
    "waiting",
    "reading",
    "read",
    "separator_needed",
    "stopped",
    "refused",
    "infected",
  ]),
  advice: adviceSchema.nullable(),
  readAgain: z.boolean(),
  otherSeparator: z.boolean(),
  separator: separatorSchema.nullable(),
  summary: z
    .object({
      rows: count,
      columns: count,
      sheet: z.string(),
      text: z.string(),
    })
    .nullable(),
  letters: z.object({ samples: z.array(z.string()).nullable() }).nullable(),
});

export type FileAnswer = z.output<typeof fileSchema>;

export const importAnswer = z.object({
  id: z.guid(),
  hidden: z.boolean(),
  name: z.string().nullable(),
  kind: z.string(),
  status: z.object({ code: statusSchema, label: z.string() }),
  revision: row,
  confirmed: z.boolean(),
  check: z
    .discriminatedUnion("state", [
      z.object({
        state: z.literal("running"),
        startedAt: z.string(),
        working: z.boolean(),
      }),
      adviceSchema.extend({ state: z.literal("stopped") }),
    ])
    .nullable(),
  groups: z.array(
    z.object({ group: groupSchema, label: z.string(), rows: count }),
  ),
  plan: z
    .object({ revision: row, rows: count, new: count, needsFixing: count })
    .nullable(),
  outcomes: z.object({ written: count, notWritten: count }),
  confirm: z.string().nullable(),
  notice: z.string().nullable(),
  prepared: z
    .object({
      file: fileSchema.nullable(),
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

const notOpenSchema = z.object({ rows: count, label: z.string() });

export const rowsAnswer = z.object({
  hidden: z.boolean(),
  rows: z.array(
    z.object({
      row,
      group: groupSchema,
      cells: z
        .array(z.object({ column: row, label: z.string(), value: z.string() }))
        .nullable(),
      problems: z.array(adviceSchema.extend({ label: z.string() })),
      reason: adviceSchema.extend({ code: z.string() }).nullable(),
      notice: z.string().optional(),
      match: z
        .object({ record: z.string(), how: z.string().nullable() })
        .nullable(),
      changes: z
        .array(
          z.object({
            label: z.string(),
            now: z.string().nullable(),
            inYourFile: z.string().nullable(),
            result: z.string().nullable(),
            note: z.string().nullable(),
          }),
        )
        .nullable(),
      decision: decisionSchema.nullable(),
      choices: z.array(offeredSchema).nullable(),
      notPossible: z.array(offeredSchema.extend(adviceSchema.shape)).nullable(),
    }),
  ),
  nextAfterRow: row.nullable(),
  notOpen: notOpenSchema.nullable(),
  reasons: z
    .array(
      adviceSchema.extend({
        code: z.string(),
        rows: count,
        choices: z.array(offeredSchema.extend({ rows: count })).nullable(),
      }),
    )
    .nullable(),
});

export type RowsAnswer = z.output<typeof rowsAnswer>;

export const decidedAnswer = savedAnswer.extend({
  decided: count,
  others: count,
  notPossible: count,
});

export type DecidedAnswer = z.output<typeof decidedAnswer>;

export const outcomesAnswer = z.object({
  rows: z.array(
    z.object({
      row,
      happened: z.string(),
      nextStep: z.string().nullable(),
    }),
  ),
  nextAfterRow: row.nullable(),
  notOpen: notOpenSchema.nullable(),
});

export type OutcomesAnswer = z.output<typeof outcomesAnswer>;

export const refusalAnswer = z.object({
  error: z.string(),
  code: z.string(),
  nextStep: z.string(),
  present: decisionSchema.extend({ yours: z.boolean() }).optional(),
});

export type RefusalAnswer = z.output<typeof refusalAnswer>;
