import { z } from "zod";
import {
  donorRestrictionSchema,
  ENTRY_CENTS_LIMIT,
  ENTRY_KINDS,
  entryRefusalSchema,
} from "./entries-answer";
import { activityRegionSchema, expenseFunctionSchema } from "./expense-answers";
import { restrictionKeySchema } from "./terms-answer";

export const JOURNAL_COLUMNS = [
  "date",
  "reference",
  "account",
  "fund",
  "purpose",
  "region",
  "debit",
  "credit",
  "amount",
  "currency",
  "restriction",
] as const;

export type JournalColumn = (typeof JOURNAL_COLUMNS)[number];

const code = z.string().trim().min(1).max(150);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const version = z.number().int().nonnegative();

const mapping = z.strictObject({
  columns: z.partialRecord(z.enum(JOURNAL_COLUMNS), code),
  accounts: z.record(code, z.guid()),
  funds: z.record(code, z.guid()),
  functions: z.record(code, expenseFunctionSchema),
  dateOrder: z.enum(["ymd", "mdy", "dmy"]).default("ymd"),
  decimal: z.enum([".", ","]).default("."),
  negativeDebit: z.boolean().default(false),
});

export type JournalMapping = z.infer<typeof mapping>;

const line = z.strictObject({
  row: z.number().int().positive(),
  account: code,
  fund: code,
  purpose: z.string().max(150),
  region: z.union([activityRegionSchema, z.literal("")]),
  cents: z
    .number()
    .int()
    .min(-ENTRY_CENTS_LIMIT)
    .max(ENTRY_CENTS_LIMIT)
    .refine((value) => value !== 0),
  currency: z.literal("USD").optional(),
  fact: z.enum(["gift", "payment", "release"]).optional(),
  factId: z.guid().optional(),
  restriction: donorRestrictionSchema.optional(),
  restrictionKey: restrictionKeySchema.optional(),
});

export type JournalLine = z.infer<typeof line>;

const journal = z.strictObject({
  date: z.iso.date(),
  reference: z.string().trim().min(1).max(100),
  reason: z.string().trim().max(350),
  reverse: z.boolean(),
  separate: z
    .array(
      z.union([
        z.strictObject({ entryId: z.guid() }),
        z.strictObject({ reference: z.string().trim().min(1).max(100) }),
      ]),
    )
    .min(1)
    .optional(),
  kind: z.enum(ENTRY_KINDS).optional(),
  lines: z.array(line).min(1).max(2000),
});

export type Journal = z.infer<typeof journal>;

export function journalFileFits(journals: readonly Journal[]) {
  let count = 0;
  let lines = 0;

  for (const item of journals) {
    const entries = item.reverse ? 2 : 1;
    count += entries;
    lines += entries * item.lines.length;
  }

  return count <= 60 && lines <= 2000;
}

const file = z
  .strictObject({
    size: z
      .number()
      .int()
      .positive()
      .max(15 * 1024 * 1024),
    sha256: digest,
    version,
    mapping,
    journals: z.array(journal).min(1).max(60),
  })
  .refine((value) => journalFileFits(value.journals));

export type JournalFile = z.infer<typeof file>;

const source = z.string().trim().min(1).max(100);

const bankLine = z.strictObject({
  date: z.iso.date(),
  cents: z.number().int().positive().max(ENTRY_CENTS_LIMIT),
});

const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("sources") }),
  z.strictObject({
    action: z.literal("payments"),
    lines: z.array(bankLine).min(1).max(2000),
  }),
  z.strictObject({ action: z.literal("mapping"), source }),
  z.strictObject({ action: z.literal("preview"), source, file }),
  z.strictObject({ action: z.literal("post"), source, file, preview: digest }),
]);

export type JournalRequest = z.infer<typeof request>;

export const journalCommand = z.strictObject({ commandId: z.guid(), request });

const journalReason = z.enum([
  "unbalanced",
  "fund_closed",
  "gift_release",
  "currency",
  "function_unknown",
  "line_invalid",
  "source_required",
  "payment_unknown",
  "payment_booked",
  "file_limit",
  "correction_stands",
  "reference_repeated",
  "reference_changed",
  "same_journal",
  "already_imported",
  "look_again",
]);

export type JournalReason = z.infer<typeof journalReason>;

const problem = z.strictObject({
  row: z.number().int().positive(),
  reason: z.union([journalReason, entryRefusalSchema]),
  turn: z.boolean().optional(),
  possible: z.boolean().optional(),
  entryId: z.guid().optional(),
  entryDate: z.iso.date().optional(),
  entryReference: z.string().optional(),
  fundId: z.guid().optional(),
  difference: z.number().int().optional(),
  balance: z
    .array(
      z.strictObject({
        accountId: z.guid(),
        fundId: z.guid(),
        cents: z.number().int(),
        purpose: expenseFunctionSchema.optional(),
        region: activityRegionSchema.optional(),
        restriction: donorRestrictionSchema.optional(),
        restrictionKey: restrictionKeySchema.optional(),
      }),
    )
    .optional(),
  differenceKind: z
    .enum(["lines", "date", "payment", "offset", "kind"])
    .optional(),
});

export type JournalProblem = z.infer<typeof problem>;

export const journalAnswerSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("sources"), sources: z.array(source) }),
  z.strictObject({ outcome: z.literal("payments_hidden") }),
  z.strictObject({
    outcome: z.literal("payments"),
    payments: z.array(
      bankLine.extend({
        id: z.guid(),
        reference: z.string().nullable(),
        entryId: z.guid().optional(),
        entryReference: z.string().optional(),
        possible: z.boolean().optional(),
      }),
    ),
  }),
  z.strictObject({
    outcome: z.literal("mapping"),
    version,
    mapping: mapping.nullable(),
    setBy: z.guid().nullable(),
    setAt: z.iso.datetime({ offset: true }).nullable(),
  }),
  z.strictObject({ outcome: z.literal("ready"), version, preview: digest }),
  z.strictObject({ outcome: z.literal("stale") }),
  z.strictObject({
    outcome: z.literal("refused"),
    problems: z.array(problem).min(1),
  }),
  z.strictObject({
    outcome: z.enum(["applied", "exact_replay"]),
    version,
    entries: z
      .array(
        z.strictObject({
          entryId: z.guid(),
          turnId: z.guid().nullable(),
          reference: z.string(),
        }),
      )
      .min(1),
  }),
]);

export type JournalAnswer = z.infer<typeof journalAnswerSchema>;
