import { z } from "zod";

import { importProfiles } from "@asym/lib/import/profiles";

import { accountingBlockSchema } from "./answer";

export const BANK_STATEMENT_PROFILE = importProfiles.current("bank-statement");

const { maxColumns: MOST_COLUMNS, maxRows: MOST_ROWS } =
  BANK_STATEMENT_PROFILE.bounds;

export const BANK_WORDS = { most: 8, longest: 40 } as const;

export const BANK_TEXT_LIMIT = 500;

export const BANK_LABEL_LIMIT = 80;

export const BANK_AMOUNT_LIMIT = 99_999_999_999_999;

export function rangesOf(ordinals: readonly number[]) {
  const ranges: [number, number][] = [];

  for (const ordinal of ordinals) {
    const last = ranges.at(-1);

    if (last?.[1] === ordinal - 1) {
      last[1] = ordinal;
    } else {
      ranges.push([ordinal, ordinal]);
    }
  }

  return ranges;
}

const directionSchema = z.enum(["money_in", "money_out"]);

export type BankDirection = z.infer<typeof directionSchema>;

const bookingStatusSchema = z.enum(["posted", "pending"]);

const column = z.number().int().min(1).max(MOST_COLUMNS);

const words = z
  .array(z.string().trim().max(BANK_WORDS.longest))
  .max(BANK_WORDS.most + 1);

const amountReadingSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("signed"),
    column,
    moneyOut: z.enum(["minus", "plus"]),
  }),
  z.strictObject({
    kind: z.literal("two_columns"),
    moneyInColumn: column,
    moneyOutColumn: column,
    moneyOut: z.enum(["minus", "plus"]),
  }),
  z.strictObject({
    kind: z.literal("words"),
    column,
    wordsColumn: column,
    moneyIn: words,
    moneyOut: words,
  }),
]);

const statusReadingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all_posted") }),
  z.strictObject({
    kind: z.literal("words"),
    column,
    posted: words,
    pending: words,
  }),
]);

export const bankFileLayoutSchema = z.strictObject({
  separator: z.enum([",", ";", "\t"]),
  headerRow: z.number().int().min(0).max(100),
  encoding: z.literal("windows-1252").optional(),
});

export type BankFileLayout = z.infer<typeof bankFileLayoutSchema>;

export type BankFields =
  | "amount"
  | "bank_account"
  | "currency"
  | "date"
  | "description"
  | "direction"
  | "money_in"
  | "money_out"
  | "reference"
  | "status";

export function columnsOf(
  reading: Omit<z.infer<typeof chosenReadingSchema>, "layout">,
): ReadonlyMap<BankFields, number> {
  const { amount, status } = reading;
  const columns = new Map<BankFields, number>([["date", reading.dateColumn]]);

  if (amount.kind === "two_columns") {
    columns.set("money_in", amount.moneyInColumn);
    columns.set("money_out", amount.moneyOutColumn);
  } else {
    columns.set("amount", amount.column);
  }

  if (amount.kind === "words") {
    columns.set("direction", amount.wordsColumn);
  }

  if (status.kind === "words") {
    columns.set("status", status.column);
  }

  for (const [field, chosen] of [
    ["description", reading.descriptionColumn],
    ["reference", reading.referenceColumn],
    ["bank_account", reading.accountColumn],
    ["currency", reading.currencyColumn],
  ] as const) {
    if (chosen !== null) {
      columns.set(field, chosen);
    }
  }

  return columns;
}

const chosenReadingSchema = z.strictObject({
  layout: bankFileLayoutSchema,
  dateColumn: column,
  dateOrder: z.enum(["ymd", "mdy", "dmy"]),
  decimalMark: z.enum([".", ","]),
  amount: amountReadingSchema,
  status: statusReadingSchema,
  descriptionColumn: column.nullable(),
  referenceColumn: column.nullable(),
  accountColumn: column.nullable(),
  currencyColumn: column.nullable(),
});

const wordOf = (word: string) => word.trim().toLowerCase();

const overlap = (left: readonly string[], right: readonly string[]) => {
  const known = new Set(left.map((word) => wordOf(word)));

  return right.some((word) => known.has(wordOf(word)));
};

export const bankReadingSchema = chosenReadingSchema.superRefine(
  (reading, context) => {
    const columns = [...columnsOf(reading).values()];

    if (new Set(columns).size !== columns.length) {
      context.addIssue({ code: "custom", message: "column_used_twice" });
    }

    const { amount, status } = reading;

    if (
      (amount.kind === "words" && overlap(amount.moneyIn, amount.moneyOut)) ||
      (status.kind === "words" && overlap(status.posted, status.pending))
    ) {
      context.addIssue({ code: "custom", message: "word_used_twice" });
    }
  },
);

export type BankReading = z.infer<typeof bankReadingSchema>;

export const bankFileProblemSchema = z.enum([
  "encoding_unknown",
  "separator_unknown",
  "columns_unresolved",
  "rows_exceeded",
  "file_too_large",
  "cell_exceeded",
  "columns_exceeded",
  "no_rows",
  "no_money_moved",
]);

export type BankFileProblem = z.infer<typeof bankFileProblemSchema>;

export const BANK_FILE_PROBLEMS: Record<BankFileProblem, string> = {
  encoding_unknown:
    "Asym can’t read the letters in this file. Save it as CSV with UTF-8 and try again.",
  separator_unknown: "Choose what stands between the columns of this file.",
  columns_unresolved:
    "The columns don’t match this file. Check which row holds the column names.",
  rows_exceeded: `This file has more than ${MOST_ROWS.toLocaleString("en-US")} rows. Export a shorter period and import the parts one by one.`,
  file_too_large:
    "This file is too large. Export a shorter period and import the parts one by one.",
  cell_exceeded:
    "One cell of this file is too long to be a bank statement. Check the file.",
  columns_exceeded: `This file has more than ${MOST_COLUMNS} columns. Check the file.`,
  no_rows: "This file has no rows.",
  no_money_moved: "No row of this file moves any money.",
};

export const bankRowProblemSchema = z.enum([
  "row_skipped",
  "extra_cell",
  "malformed_quote",
  "formula_cell",
  "date_missing",
  "date_unreadable",
  "date_in_future",
  "amount_missing",
  "amount_unreadable",
  "amount_twice",
  "amount_too_large",
  "sign_unexpected",
  "direction_unknown",
  "status_unknown",
  "account_differs",
  "currency_differs",
  "reference_repeated",
  "text_too_long",
]);

export type BankRowProblemCode = z.infer<typeof bankRowProblemSchema>;

export const BANK_ROW_PROBLEMS: Record<BankRowProblemCode, string> = {
  row_skipped:
    "This row holds a date and an amount, but it would be left out. Check which row holds the column names.",
  extra_cell:
    "This row has more cells than the others. An amount or a text may need quotation marks.",
  malformed_quote: "A quotation mark is open or in the wrong place.",
  formula_cell: "This cell starts like a spreadsheet formula.",
  date_missing: "There is no date.",
  date_unreadable: "This isn’t a date in the order you chose.",
  date_in_future: "This date is more than a week ahead.",
  amount_missing: "There is no amount.",
  amount_unreadable: "This isn’t an amount in the form you chose.",
  amount_twice: "There is an amount for money in and one for money out.",
  amount_too_large: "This amount is too large.",
  sign_unexpected: "The sign here contradicts how you said money out is shown.",
  direction_unknown:
    "You haven’t said whether this word or blank cell means money in or money out.",
  status_unknown:
    "You haven’t said whether this word or blank cell means posted or pending.",
  account_differs: "This row belongs to another bank account.",
  currency_differs: "This row is in another currency.",
  reference_repeated:
    "Several rows have this reference, so it doesn’t tell rows apart.",
  text_too_long: "This text is too long.",
};

const rowRangeSchema = z.tuple([z.number().int(), z.number().int()]);

const bankRowProblemsSchema = z.object({
  code: bankRowProblemSchema,
  column: z.number().int().positive(),
  rows: z.array(rowRangeSchema),
});

export type BankRowProblems = z.infer<typeof bankRowProblemsSchema>;

const shownRowSchema = z.object({
  row: z.number().int().positive(),
  bankDate: z.iso.date(),
  direction: directionSchema,
  amountMinor: z.number().int().positive(),
  bookingStatus: bookingStatusSchema,
  description: z.string().nullable(),
});

export type BankShownRow = z.infer<typeof shownRowSchema>;

const minorUnits = z.string().regex(/^\d+$/u);

export const bankReadBackSchema = z.object({
  rowCount: z.number().int().positive(),
  pendingCount: z.number().int().nonnegative(),
  moneyInCount: z.number().int().nonnegative(),
  moneyInMinor: minorUnits,
  moneyOutCount: z.number().int().nonnegative(),
  moneyOutMinor: minorUnits,
  leftOutCount: z.number().int().nonnegative(),
  leftOutRanges: z.array(rowRangeSchema),
  firstRows: z.array(shownRowSchema),
});

export type BankReadBack = z.infer<typeof bankReadBackSchema>;

export const bankFileColumnsSchema = z.object({
  layout: bankFileLayoutSchema,
  rowCount: z.number().int().positive(),
  columns: z.array(
    z.object({
      column: z.number().int().positive(),
      name: z.string(),
      examples: z.array(z.string()),
      words: z.array(z.string()).nullable(),
    }),
  ),
  firstRows: z.array(
    z.object({
      row: z.number().int().positive(),
      cells: z.array(z.string()),
    }),
  ),
});

export type BankFileColumns = z.infer<typeof bankFileColumnsSchema>;

export const bankComparisonSchema = z.object({
  comparisonSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  firstDate: z.iso.date(),
  lastDate: z.iso.date(),
  newCount: z.number().int().nonnegative(),
  alreadyCount: z.number().int().nonnegative(),
  changedCount: z.number().int().nonnegative(),
  letGoCount: z.number().int().nonnegative(),
  changedRows: z.array(shownRowSchema),
  edgeCount: z.number().int().nonnegative(),
  edgeRows: z.array(shownRowSchema),
  alreadyRanges: z.array(rowRangeSchema),
  overlaps: z.array(
    z.object({
      statementId: z.string(),
      firstDate: z.iso.date(),
      lastDate: z.iso.date(),
      newInsideCount: z.number().int().nonnegative(),
      newInsideRows: z.array(z.number().int().positive()),
      missingInsideCount: z.number().int().nonnegative(),
    }),
  ),
});

export type BankComparison = z.infer<typeof bankComparisonSchema>;

const bankAccountSchema = z.object({
  bankAccountId: z.string(),
  label: z.string(),
  last4: z.string().nullable(),
  currency: z.string(),
});

export type BankAccount = z.infer<typeof bankAccountSchema>;

const bankStatementSchema = z.object({
  statementId: z.string(),
  bankAccountId: z.string(),
  fileId: z.string(),
  firstDate: z.iso.date(),
  lastDate: z.iso.date(),
  rowCount: z.number().int().positive(),
  newCount: z.number().int().nonnegative(),
  changedCount: z.number().int().nonnegative(),
  alreadyCount: z.number().int().nonnegative(),
  leftOutCount: z.number().int().nonnegative(),
  leftOutRanges: z.array(rowRangeSchema),
  importedAt: z.string(),
  importedByName: z.string().nullable(),
  standing: z.enum(["live", "withdrawn", "replaced"]),
  withdrawalReason: z.string().nullable(),
});

export type BankStatement = z.infer<typeof bankStatementSchema>;

const bankObservationSchema = z.object({
  observationId: z.string(),
  bankAccountId: z.string(),
  sourceLane: z.enum(["statement_import", "staff_confirmed"]),
  standing: z.enum(["current", "withdrawn", "replaced"]),
  bookingStatus: bookingStatusSchema,
  canConfirmMatch: z.boolean(),
  bankDate: z.iso.date(),
  direction: directionSchema,
  amountMinor: z.number().int().positive(),
  currency: z.string(),
  description: z.string().nullable(),
  explanation: z.string().nullable(),
  withdrawalReason: z.string().nullable(),
  statementId: z.string().nullable(),
  rowNumber: z.number().int().positive().nullable(),
  recordedAt: z.string(),
  recordedByName: z.string().nullable(),
});

export type BankObservation = z.infer<typeof bankObservationSchema>;

export const bankEvidenceSchema = z.object({
  legalEntityId: z.string(),
  today: z.iso.date(),
  accounts: z.array(bankAccountSchema),
  statements: z.array(bankStatementSchema),
  observations: z.array(bankObservationSchema),
  hasMore: z.boolean(),
  filesCanBeAdded: z.boolean(),
});

export type BankEvidence = z.infer<typeof bankEvidenceSchema>;

export const bankEvidenceAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), evidence: bankEvidenceSchema }),
  z.object({ state: z.literal("blocked"), reason: accountingBlockSchema }),
]);

export type BankEvidenceAnswer = z.infer<typeof bankEvidenceAnswerSchema>;

export const bankColumnsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("read"), file: bankFileColumnsSchema }),
  z.object({ state: z.literal("unreadable"), problem: bankFileProblemSchema }),
]);

export type BankColumnsAnswer = z.infer<typeof bankColumnsAnswerSchema>;

const unreadStates = [
  z.object({ state: z.literal("unreadable"), problem: bankFileProblemSchema }),
  z.object({
    state: z.literal("problems"),
    problems: z.array(bankRowProblemsSchema).min(1),
  }),
] as const;

const alreadyImportedSchema = z.object({
  state: z.literal("already_imported"),
  statementId: z.string(),
});

const rowHereTwiceSchema = z.object({
  state: z.literal("row_here_twice"),
  row: z.number().int().positive(),
  statementId: z.string(),
  firstDate: z.iso.date(),
  lastDate: z.iso.date(),
});

export type BankRowHereTwice = Omit<
  z.infer<typeof rowHereTwiceSchema>,
  "state"
>;

export const bankCheckAnswerSchema = z.discriminatedUnion("state", [
  ...unreadStates,
  alreadyImportedSchema,
  rowHereTwiceSchema,
  z.object({
    state: z.literal("ready"),
    readBack: bankReadBackSchema,
    comparison: bankComparisonSchema,
  }),
]);

export type BankCheckAnswer = z.infer<typeof bankCheckAnswerSchema>;

export const bankImportAnswerSchema = z.discriminatedUnion("state", [
  ...unreadStates,
  alreadyImportedSchema,
  rowHereTwiceSchema,
  z.object({
    state: z.literal("imported"),
    statementId: z.string(),
    rowCount: z.number().int().positive(),
    newCount: z.number().int().nonnegative(),
    changedCount: z.number().int().nonnegative(),
    alreadyCount: z.number().int().nonnegative(),
    leftOutCount: z.number().int().nonnegative(),
  }),
]);

export type BankImportAnswer = z.infer<typeof bankImportAnswerSchema>;

export const bankFileStartedSchema = z.object({
  fileId: z.string(),
  uploadUrl: z.string(),
});

export const bankFileCheckedSchema = z.object({ fileId: z.string() });

const settled = { outcome: z.enum(["applied", "exact_replay"]) };

export const bankAccountAddedSchema = z.object({
  ...settled,
  bankAccountId: z.string(),
});

export type BankAccountAdded = z.infer<typeof bankAccountAddedSchema>;

export const bankStatementWithdrawnSchema = z.object({
  ...settled,
  statementId: z.string(),
  withdrawnCount: z.number().int().nonnegative(),
  restoredCount: z.number().int().nonnegative(),
});

export type BankStatementWithdrawn = z.infer<
  typeof bankStatementWithdrawnSchema
>;

export const bankEvidenceChangedSchema = z.object({
  ...settled,
  observationId: z.string(),
});

export type BankEvidenceChanged = z.infer<typeof bankEvidenceChangedSchema>;

export const bankRefusalSchema = z.enum([
  "account_label_invalid",
  "account_label_has_number",
  "account_label_taken",
  "account_last4_invalid",
  "account_currency_invalid",
  "file_missing",
  "file_read_differently",
  "file_in_other_account",
  "file_needs_administrator",
  "rows_match_twice",
  "reference_left_out",
  "changes_not_accepted",
  "reason_missing",
  "reason_too_long",
  "bank_date_invalid",
  "bank_date_in_the_future",
  "direction_missing",
  "amount_invalid",
  "explanation_missing",
  "explanation_too_long",
  "nothing_changed",
  "evidence_from_statement",
]);

export type BankRefusal = z.infer<typeof bankRefusalSchema>;

export const BANK_REFUSED: Record<BankRefusal, string> = {
  account_label_invalid: `Give a name of ${BANK_LABEL_LIMIT} characters or fewer.`,
  account_label_has_number:
    "Leave the account number out of the name. Only the last four digits may be here.",
  account_label_taken: "Another bank account already has this name.",
  account_last4_invalid:
    "Enter exactly the last four digits, or leave it empty.",
  account_currency_invalid: "Choose the currency of this account.",
  file_missing: "The uploaded file isn’t here any more. Choose the file again.",
  file_read_differently:
    "This file was already imported and read in another way. Replace that statement instead.",
  file_in_other_account:
    "This file was already imported for another bank account. Withdraw it there first.",
  file_needs_administrator:
    "This file can’t be imported here. Ask an administrator of your organization.",
  reference_left_out:
    "This file holds a row that is already here with the bank’s own reference, but you read the file without one. Choose the column that holds the reference.",
  rows_match_twice:
    "Two rows of this file match the same earlier row. Check which column holds the bank’s own reference.",
  changes_not_accepted:
    "This file changes rows that are already here. Say that you accept the changes.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BANK_TEXT_LIMIT} characters or fewer.`,
  bank_date_invalid: "Enter the date on the bank’s side.",
  bank_date_in_the_future: "This date hasn’t come yet.",
  direction_missing: "Say whether money came in or went out.",
  amount_invalid: "Enter an amount above zero.",
  explanation_missing: "Say how you know this.",
  explanation_too_long: `Keep the explanation to ${BANK_TEXT_LIMIT} characters or fewer.`,
  nothing_changed: "Nothing is different from what is there now.",
  evidence_from_statement:
    "This row came from a statement. Replace or withdraw the statement instead.",
};

export const rowHereTwiceWords = (
  { row, firstDate, lastDate }: BankRowHereTwice,
  dayOf: (date: string) => string,
) =>
  `Row ${row} of this file matches two rows that are here: one by the bank’s reference, and one in the statement of ${dayOf(firstDate)} to ${dayOf(lastDate)} by all its cells. Replace that statement with this file, or withdraw it and import this file again.`;

export const BANK_CHANGED =
  "Something changed in the meantime, so nothing was saved. Check what it says now.";
