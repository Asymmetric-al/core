import { DATE_FORMATS } from "@asym/lib/import/cells";
import { z } from "zod";

import {
  CLEAR_ACTIONS,
  COLUMN_MODES,
  LEFT_OUT_REASONS,
  PROPOSED_AS,
} from "./column-labels";
import { discardAnswer, renamedAnswer } from "./import-list-answer";

export { matchesSourceLabel } from "./source-names";

export const PART_BYTES = 4_194_304;

export const FILE_BUCKET = "staff-import-files";

export const SEARCH_HEADER = "x-import-search";

export const ENDS_THE_UPLOAD = [
  "changed_elsewhere",
  "excel_file_too_large",
  "file_incomplete",
  "file_too_large",
  "upload_out_of_date",
] as const;

export const FILE_EXTENSIONS = [".csv", ".tsv", ".txt", ".xlsx"] as const;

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
  "waiting_to_start",
  "importing",
  "stopping",
  "done",
  "needs_attention",
  "stopped",
  "failed",
  "discarded",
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

const changedSchema = z.object({
  changedAt: z.iso.datetime({ offset: true }),
  happened: z.string().optional(),
  nextStep: z.string().optional(),
});

export const editRefusalAnswer = z.object({
  error: z.string(),
  code: z.string(),
  nextStep: z.string(),
  present: changedSchema.optional(),
});

export type SavedAnswer = z.output<typeof savedAnswer>;

export const broughtInAnswer = savedAnswer.extend({
  refused: z.array(row).default([]),
});

export type BroughtInAnswer = z.output<typeof broughtInAnswer>;

export const confirmedAnswer = savedAnswer.extend({ started: z.boolean() });

export type ConfirmedAnswer = z.output<typeof confirmedAnswer>;

export const uploadAnswer = savedAnswer.extend({
  uploadId: z.guid(),
  receivedBytes: count,
  finished: z.boolean(),
  nextPart: z
    .object({
      address: z.url(),
      byteLength: z.int().positive().max(PART_BYTES),
    })
    .nullable(),
});

export type UploadAnswer = z.output<typeof uploadAnswer>;

const adviceSchema = z.object({ happened: z.string(), nextStep: z.string() });

const dateFormatSchema = z.enum(DATE_FORMATS);

const reasonSchema = z.object({
  reason: z.string().nullable(),
  at: z.string(),
  day: z.string(),
  yours: z.boolean(),
});

const columnRulesSchema = z.object({
  dateFormat: dateFormatSchema.optional(),
  country: z.string().optional(),
  blankTokens: z.array(z.string()).optional(),
  override: reasonSchema.optional(),
});

const mappingSchema = z.object({
  offer: z.object({ id: z.guid(), version: row }).optional(),
  version: row.optional(),
  hasEdits: z.boolean().optional(),
  headerRow: row,
  separator: separatorSchema.nullable(),
  sheet: row.nullable(),
  confirmed: z.boolean(),
  fileId: z.string().optional(),
  columns: z.array(
    z.object({
      column: row,
      header: z.string(),
      empty: z.boolean(),
      proposed: z.string().nullable(),
      proposedAs: z.enum(PROPOSED_AS).optional(),
      restriction: z.string().nullable().optional(),
      examples: z.array(z.string()),
      field: z.string().nullable(),
      chosen: z.boolean().optional(),
      reason: z.enum(LEFT_OUT_REASONS).optional(),
      fromAddressService: z.boolean().optional(),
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

const fileSchema = z.object({
  id: z.guid(),
  name: z.string().nullable(),
  state: z.enum([
    "waiting",
    "reading",
    "read",
    "separator_needed",
    "sheet_needed",
    "stopped",
    "refused",
    "infected",
  ]),
  advice: adviceSchema.nullable(),
  readRevision: z.int().positive(),
  readAgain: z.boolean(),
  otherSeparator: z.boolean(),
  separator: separatorSchema.nullable(),
  sheets: z.array(
    z.object({
      ordinal: row,
      name: z.string().nullable(),
      hidden: z.boolean(),
    }),
  ),
  sheet: row.nullable(),
  summary: z
    .object({
      rows: count,
      allRows: count.optional(),
      columns: count,
      sheet: z.string().nullable(),
      text: z.string().nullable(),
      formulas: count.nullable(),
    })
    .nullable(),
  letters: z.object({ samples: z.array(z.string()).nullable() }).nullable(),
});

export type FileAnswer = z.output<typeof fileSchema>;

export const importAnswer = z.object({
  startedBy: z.string(),
  history: z.array(
    z.object({
      revision: row,
      who: z.string(),
      did: z.string(),
      when: z.string(),
      at: z.string(),
    }),
  ),
  rebuilt: z.string().nullable(),
  followOnly: z.boolean(),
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
      updates: count,
      needsFixing: count,
      needsCheck: z.boolean().optional(),
    })
    .nullable(),
  overrides: z
    .array(reasonSchema.extend({ column: row, header: z.string().nullable() }))
    .optional(),
  leftOut: z.array(
    z.object({
      column: row,
      header: z.string().nullable(),
      reason: z.string(),
    }),
  ),
  columnModes: z
    .array(
      z.object({
        column: row,
        header: z.string().nullable(),
        label: z.string(),
        mode: z.enum(COLUMN_MODES),
        modes: z.array(z.enum(COLUMN_MODES)).optional(),
        mayChoose: z.boolean(),
        changes: z.string().nullable().optional(),
        note: z.string().nullable(),
        clear: z
          .object({
            isOn: z.boolean(),
            isConfirmed: z.boolean(),
            values: count.nullable(),
            since: count.nullable(),
            words: z.string().nullable(),
            note: z.string().nullable(),
            may: z.array(z.enum(CLEAR_ACTIONS)),
          })
          .nullable()
          .optional(),
      }),
    )
    .optional(),
  notWritten: z.array(z.object({ field: z.string(), happened: z.string() })),
  cannotConfirm: adviceSchema.nullable(),
  confirmNote: z.string().nullable(),
  discard: discardAnswer.optional(),
  mayDiscard: z.boolean().optional(),
  renamed: renamedAnswer,
  rename: z.object({ version: count }).nullable().optional(),
  summary: z
    .array(z.object({ code: z.string(), label: z.string(), count }))
    .optional(),
  finishedAt: z.string().nullable().optional(),
  reversalDeadline: z.string().nullable().optional(),
  reversalHint: z.string().nullable().optional(),
  reversal: z.literal(true).optional(),
  reviewDeadline: z.string().nullable().optional(),
  reviewEnded: z.boolean().optional(),
  notReviewedInTime: count.optional(),
  leftOutInReview: count.optional(),
  reviewsHeld: z.literal(true).optional(),
  ownReviews: z
    .array(
      z.object({
        row,
        state: z.enum(["open", "stored", "came_back"]),
        says: z.string(),
      }),
    )
    .max(100)
    .optional(),
  stopReviewId: z.guid().optional(),
  peopleLink: z.object({ path: z.string() }).optional(),
  resultsDownload: z.literal(true).optional(),
  didNotComeIn: z.object({ rows: z.number(), open: z.number() }).optional(),
  outcomes: z.object({
    written: count,
    notWritten: count,
    filledIn: count,
    notFilledIn: count,
    kept: count,
    allKept: count,
    inReview: count.optional(),
  }),
  whatChanged: z
    .array(
      z.object({
        group: groupSchema,
        label: z.string(),
        before: count,
        now: count,
      }),
    )
    .nullable(),
  readingChanged: z.boolean().optional(),
  valuesChanged: z
    .array(
      z.object({ column: row, label: z.string(), before: count, now: count }),
    )
    .optional(),
  confirm: z.string().nullable(),
  confirmWarns: z.boolean().optional(),
  confirmUnchecked: z.boolean(),
  accessEnds: z.string().nullable(),
  notice: z.string().nullable(),
  filing: z.boolean().optional(),
  rowsUnsure: z.boolean().optional(),
  endUnchecked: z.boolean().optional(),
  resume: z.object({ remaining: row }).nullish(),
  end: z
    .object({
      wish: z.enum(["cancel", "stop"]),
      label: z.string(),
      note: z.string(),
    })
    .nullable(),
  prepared: z
    .object({
      hasValueChoices: z.literal(true).optional(),
      maySeeFileName: z.boolean().optional(),
      file: fileSchema.nullable(),
      mapping: mappingSchema.nullable(),
      picked: z
        .object({
          headerRow: row.nullable(),
          separator: separatorSchema.nullable(),
        })
        .nullable(),
      fields: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          required: z.boolean(),
          address: z.boolean(),
          kind: z.string(),
          blankTokens: z.array(z.string()),
        }),
      ),
      lockedFields: z.array(z.string()),
      sources: z
        .object({
          fields: z.array(z.string()),
          known: z.array(z.object({ id: z.guid(), label: z.string() })),
          chosen: z.guid().nullable(),
        })
        .optional(),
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
  withheld: z.literal(true).optional(),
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

const rowChanges = z
  .array(
    z.object({
      label: z.string(),
      now: z.string().nullable(),
      inYourFile: z.string().nullable(),
      result: z.string().nullable(),
      note: z.string().nullable(),
      clears: z.literal(true).optional(),
    }),
  )
  .nullable();

export const valuesAnswer = z.object({
  revision: row,
  label: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  values: z.array(
    z.object({
      row,
      rows: row,
      source: z.string(),
      spellings: z.array(z.string()),
      otherSpellings: z.int().nonnegative(),
      decided: z.boolean(),
      optionId: z.string().nullable(),
    }),
  ),
  nextAfterRow: row.nullable(),
});

export type ValuesAnswer = z.output<typeof valuesAnswer>;

const cellSchema = z.object({
  column: row,
  label: z.string(),
  value: z.string(),
});

export const heldRowsAnswer = z.object({
  rows: z.array(
    z.object({
      row,
      cells: z.array(cellSchema),
      choices: z.array(z.enum(["bring_in", "leave_out"])).default([]),
      changes: rowChanges.unwrap().default([]),
      notes: z.array(z.string()).default([]),
      replaces: count.default(0),
      previewId: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .optional(),
      open: z.enum(["own", "other"]).optional(),
      blocked: z
        .enum(["held_row_has_closed_column", "held_row_cannot_be_used"])
        .optional(),
      person: z.object({
        label: z.string(),
        now: z.array(
          z.object({ label: z.string(), value: z.string().nullable() }),
        ),
        note: z.string().optional(),
      }),
    }),
  ),
  nextAfterRow: count.nullable(),
  valuesHidden: z.literal(true).optional(),
});

export type HeldRowsAnswer = z.output<typeof heldRowsAnswer>;

export type HeldRowsResponse = z.input<typeof heldRowsAnswer>;

export const sharedAddressSchema = z.object({
  ownGroup: groupSchema,
  state: z.enum(["open", "holds", "shares"]),
  summary: z.string(),
  seen: row,
  firstRows: z.array(row),
  firstGroups: z.array(groupSchema).optional(),
  holderRow: row.nullable(),
  yours: z.boolean(),
  action: z.string().optional(),
  explain: z.string().optional(),
  evidence: z.string().optional(),
});

export const relatedSchema = z.object({
  group: groupSchema.optional(),
  row,
  relation: z.string(),
  summary: z.string(),
  household: z.string().optional(),
});

export const rowsAnswer = z.object({
  cellsWithheld: z.literal(true).optional(),
  hidden: z.boolean(),
  valuesHidden: z.literal(true).optional(),
  rows: z.array(
    z.object({
      row,
      group: groupSchema,
      cells: z.array(cellSchema).nullable(),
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
      address: adviceSchema.optional(),
      sharedAddress: sharedAddressSchema.optional(),
      related: relatedSchema.optional(),
      notice: z.string().optional(),
      match: z
        .object({ record: z.string(), how: z.string().nullable() })
        .nullable(),
      fits: z.string().optional(),
      matches: z
        .array(
          z.object({
            id: z.guid(),
            record: z.string(),
            chosen: z.boolean(),
            restricted: z.boolean(),
            changes: rowChanges,
          }),
        )
        .optional(),
      changes: rowChanges,
      decision: decisionSchema.nullable(),
      choices: z
        .array(offeredSchema.extend({ noticeIfChosen: z.string().optional() }))
        .nullable(),
      notPossible: z.array(offeredSchema.extend(adviceSchema.shape)).nullable(),
    }),
  ),
  nextAfterRow: row.nullable(),
  notOpen: notOpenSchema.nullable(),
  related: z.object({ label: z.string(), action: z.string() }).optional(),
  reasons: z
    .array(
      adviceSchema.extend({
        code: z.string(),
        rows: count,
        decided: z.string().optional(),
        address: z.string().optional(),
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
      notes: z.array(z.string()),
      duplicate: adviceSchema.extend({ path: z.string() }).optional(),
    }),
  ),
  nextAfterRow: row.nullable(),
  notOpen: notOpenSchema.nullable(),
  valuesHidden: z.literal(true).optional(),
});

export type OutcomesAnswer = z.output<typeof outcomesAnswer>;

export const refusalAnswer = z.object({
  error: z.string(),
  code: z.string(),
  nextStep: z.string(),
  present: z
    .union([
      decisionSchema.extend({ yours: z.boolean() }),
      changedSchema,
      z.object({
        columns: z.array(row).optional(),
        fields: z.array(z.string()).optional(),
      }),
    ])
    .optional(),
});

export type RefusalAnswer = z.output<typeof refusalAnswer>;
