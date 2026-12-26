import { DATE_FORMATS } from "@asym/lib/import/cells";
import { z } from "zod";

export const REQUEST_FILE_BYTES = 4_000_000;

export const FILE_HEADERS = {
  name: "x-import-file-name",
  size: "x-import-file-size",
} as const;

export const SEARCH_HEADER = "x-import-search";

export const FILE_EXTENSIONS = [".csv", ".tsv", ".txt"] as const;

const count = z.int().nonnegative();
const row = z.int().positive();

export const separatorSchema = z.enum([",", ";", "\t"]);

export type ImportColumnAnswer = NonNullable<
  NonNullable<ImportAnswer["prepared"]>["mapping"]
>["columns"][number];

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

export const editedAnswer = savedAnswer.extend({
  changed: count,
  overBudget: z.boolean().optional(),
  operationRevision: row.optional(),
});

export const editRefusalAnswer = z.object({
  error: z.string(),
  code: z.string(),
  nextStep: z.string(),
  present: z.object({ changedAt: z.iso.datetime({ offset: true }) }).optional(),
});

export type SavedAnswer = z.output<typeof savedAnswer>;

const adviceSchema = z.object({ happened: z.string(), nextStep: z.string() });

const dateFormatSchema = z.enum(DATE_FORMATS);

const reasonSchema = z.object({
  reason: z.string().nullable(),
  at: z.string(),
  yours: z.boolean(),
});

const columnRulesSchema = z.object({
  dateFormat: dateFormatSchema.optional(),
  country: z.string().optional(),
  blankTokens: z.array(z.string()).optional(),
  override: reasonSchema.optional(),
});

const mappingSchema = z.object({
  version: row.optional(),
  hasEdits: z.boolean().optional(),
  headerRow: row,
  separator: separatorSchema,
  confirmed: z.boolean(),
  fileId: z.string().optional(),
  columns: z.array(
    z.object({
      column: row,
      header: z.string(),
      empty: z.boolean(),
      proposed: z.string().nullable(),
      field: z.string().nullable(),
      kind: z.string().optional(),
      refused: adviceSchema.optional(),
      doubt: adviceSchema.optional(),
      dates: z
        .object({
          proposed: dateFormatSchema.nullable(),
          readable: count,
          differs: z.boolean(),
          choices: z.array(
            z.object({
              format: dateFormatSchema,
              label: z.string(),
              cell: z.string().nullable(),
              reads: z.string().nullable(),
              unread: count,
            }),
          ),
        })
        .optional(),
      blankTokens: z.array(z.string()).optional(),
      rules: columnRulesSchema.optional(),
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
    .object({
      revision: row,
      rows: count,
      new: count,
      needsFixing: count,
      needsCheck: z.boolean().optional(),
    })
    .nullable(),
  overrides: z
    .array(reasonSchema.extend({ column: row, header: z.string().nullable() }))
    .optional(),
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
      idReport: z
        .array(
          z.object({
            column: row,
            header: z.string().nullable(),
            problems: z.array(adviceSchema),
          }),
        )
        .optional(),
      country: z.string().optional(),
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
  cellsWithheld: z.literal(true).optional(),
  hidden: z.boolean(),
  rows: z.array(
    z.object({
      row,
      group: groupSchema,
      cells: z
        .array(z.object({ column: row, label: z.string(), value: z.string() }))
        .nullable(),
      excluded: z.boolean().optional(),
      repairs: z
        .array(
          z.object({
            column: row,
            label: z.string(),
            code: z.string(),
            value: z.string().nullable(),
          }),
        )
        .optional(),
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
