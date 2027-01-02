import { z } from "zod";

import { AUDITOR_EXPORT_REFUSALS } from "./auditor-export-answer";
import { periodStateSchema } from "./periods-answer";
import { ACCOUNT_CLASSES } from "./reports-answer";

const id = z.guid();

const day = z.iso.date();

const cents = z.number().int();

const count = z.number().int().nonnegative();

const words = z.string().nullable();

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

const UTC =
  /^(?<second>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(?<part>\d{1,6}))?\+00:00$/u;

const moment = z
  .string()
  .regex(UTC)
  .transform((at) =>
    at.replace(
      UTC,
      (_, second: string, part: string | undefined) =>
        `${second}.${(part ?? "").padEnd(6, "0")}Z`,
    ),
  );

export const accountRow = z.object({
  account_id: id,
  number: z.string(),
  name: z.string(),
  role: z.string(),
  retired_at: moment.nullable(),
});

export const accountChangeRow = z.object({
  account_id: id,
  number: words,
  name: words,
  role: words,
  revision: count,
  action: z.string(),
  reason: words,
  applied_at: moment,
  applied_by: id,
});

const fundFacts = z.object({
  one_worker: z.boolean(),
  name: words,
  code: words,
  kind: z.string(),
  restriction_class: z.string(),
  is_active: z.boolean(),
});

export const fundRow = fundFacts.extend({ fund_id: id });

export const fundChangeRow = z.object({
  period_start: day,
  fund_id: id,
  before: fundFacts.partial().nullable(),
  after: fundFacts.partial(),
});

export const startFigureRow = z.object({
  account_id: id,
  fund_id: id,
  donor_restriction: z.string(),
  expense_function: words,
  before: cents,
});

export type StartFigure = z.infer<typeof startFigureRow>;

export const heldFigureRow = startFigureRow.extend({
  debits: cents.nonnegative(),
  credits: cents.nonnegative(),
});

export type HeldFigure = z.infer<typeof heldFigureRow>;

export const evidenceFileRow = z.object({
  file_id: id,
  used_for: z.enum(["opening", "bank_statement"]),
  file_name: z.string(),
  sha256: digest,
  label: words.optional(),
  shows: words.optional(),
  bank_account_id: id.optional(),
  statement_id: id.optional(),
  first_date: day.optional(),
  last_date: day.optional(),
});

export const personRow = z.object({ user_id: id, name: words });

export const periodRow = z.object({
  sequence: count,
  period_start: day,
  from_state: periodStateSchema,
  to_state: periodStateSchema,
  reason: z.string(),
  changed_at: moment,
  changed_by: id,
  statements: z.array(z.object({ code: z.string(), text: z.string() })),
  cards_text: words,
  entry_count: count.nullable(),
  entries_sha256: digest.nullable(),
  chain_sha256: digest.nullable(),
  record_sha256: digest.nullable(),
});

export const periodExceptionRow = z.object({
  sequence: count,
  period_start: day,
  account_id: id,
  reason: z.string(),
  status: z.string(),
  reconciled_through: day.nullable(),
  difference: z.union([cents, z.literal("unknown")]),
  policy_version: count.nullable(),
});

const openingLine = z.object({
  line: count,
  account_number: z.string(),
  account_role: z.string(),
  account_name: z.string(),
  fund_id: id,
  balance: cents,
  closing_balance: cents.nullable(),
  source: words,
  reason: words,
  purpose: words,
  ends_on: day.nullable(),
  perpetual: z.boolean().nullable(),
  gift_id: words,
  gift_reference: words,
  file_id: id.nullable(),
});

export const openingRow = z.object({
  attested_at: moment,
  attested_by: id,
  decided_at: moment,
  decided_by: id,
  reason: words,
  lines: z.array(openingLine),
});

export const policyRow = z.object({
  family: z.string(),
  version: count,
  effective_from: moment,
  confirmed_at: moment,
  confirmed_by: id,
  reason: words,
  content: z.json(),
});

export const statementRow = z.object({
  reconciliation_id: id,
  bank_account_id: id,
  label: z.string(),
  account_id: id,
  number: count,
  finished_at: moment,
  finished_by: id,
  reason: words,
  record_sha256: digest,
  figures: z.object({
    starts_on: day,
    end_date: day,
    balance_before: cents,
    closing_balance: cents,
    book_balance: cents,
    lines_open: count,
    lines_open_in: cents,
    lines_open_out: cents,
    rows_open: count,
    rows_open_total: cents,
  }),
});

export const restrictionRow = z.object({
  fund_id: id,
  restriction_key: z.string(),
  terms_version: count.nullable(),
  ends_by: words,
  ends_on: day.nullable(),
  purpose: words,
  before: cents,
  opened: cents,
  added: cents,
  released: cents,
  refunded: cents,
  moved: cents,
  other: cents,
});

export const regionRow = z.object({
  withheld_debits: cents,
  withheld_credits: cents,
  region: z.string(),
  debits: cents,
  credits: cents,
});

export const standingRow = z.object({});

export const yearRow = z.object({
  legal_entity_id: id,
  books: count,
  close: z.object({
    sequence: count,
    period_start: day,
    closed_at: moment,
    closed_by: id,
    chain_sha256: digest,
    record_sha256: digest,
  }),
  year: z.object({
    version: z.literal("accounting_year.v1"),
    starts_on: day,
    ends_on: day,
    opening_date: day,
    time_zone: z.string(),
    entity: z.object({ name: z.string(), legal_name: words }),
  }),
  roles: z.array(
    z.object({
      account_role: z.string(),
      account_class: z.enum(ACCOUNT_CLASSES),
    }),
  ),
});

type Rows<Row extends z.ZodType> = readonly z.infer<Row>[];

export interface ExportedYear extends z.infer<typeof yearRow> {
  readonly people: Rows<typeof personRow>;
  readonly accounts: Rows<typeof accountRow>;
  readonly accountChanges: Rows<typeof accountChangeRow>;
  readonly funds: Rows<typeof fundRow>;
  readonly fundChanges: Rows<typeof fundChangeRow>;
  readonly restrictions: Rows<typeof restrictionRow>;
  readonly regions: Rows<typeof regionRow>;
  readonly figures: readonly HeldFigure[];
  readonly periods: Rows<typeof periodRow>;
  readonly periodExceptions: Rows<typeof periodExceptionRow>;
  readonly opening: z.infer<typeof openingRow> | null;
  readonly policies: Rows<typeof policyRow>;
  readonly statements: Rows<typeof statementRow>;
  readonly files: Rows<typeof evidenceFileRow>;
}

export const entryRow = z.object({
  id,
  entry_date: day,
  posted_at: moment,
  origin: z.string(),
  entry_kind: z.string(),
  amount: cents.nonnegative(),
  reason: words,
  reference: words,
  posted_by: id.nullable(),
  approved_by: id.nullable(),
  source_family: words,
  source_event: words,
  source_kind: words,
  source_id: words,
  release_sequence: count.nullable(),
  correction: words,
  corrects_entry_id: id.nullable(),
  corrected_by_entry_id: id.nullable(),
  corrected_as: words,
  corrected_on: day.nullable(),
  returns_entry_id: words,
  returned_by_entry_id: words,
  policy_version: count.nullable(),
});

export type EntryRow = z.infer<typeof entryRow>;

export const lineRow = z.object({
  entry_id: id,
  ordinal: count,
  entry_date: day,
  account_id: id,
  fund_id: id,
  donor_restriction: z.string(),
  restriction_key: words,
  expense_function: words,
  region: words,
  debit: cents.positive().nullable(),
  credit: cents.positive().nullable(),
});

export type LineRow = z.infer<typeof lineRow>;

export const bankDecisionRow = z.object({
  reconciliation_id: id,
  bank_account_id: id,
  label: z.string(),
  number: count,
  sequence: count,
  change: z.string(),
  statement_id: id,
  row_number: count,
  bank_date: day,
  amount: cents,
  reason: z.string(),
  accepted_at: moment,
  accepted_by: id,
});

export type BankDecision = z.infer<typeof bankDecisionRow>;

const openItemRow = z.object({
  entry_id: id.nullable(),
  ordinal: count.nullable(),
  open_item_id: id.nullable(),
  date: day,
  reference: words,
  amount: cents,
});

export const pageOf = <Row extends z.ZodType>(row: Row) =>
  z.object({ more: z.boolean(), rows: z.array(row) });

export const openItemsPage = pageOf(openItemRow).extend({
  reconciliation_id: id.nullable(),
  through: count.nullable(),
});

export type OpenItem = z.infer<typeof openItemRow> & {
  readonly reconciliation_id: string;
};

export const exportRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: z.enum(AUDITOR_EXPORT_REFUSALS),
  months: z
    .array(
      z.object({
        period_start: day,
        state: periodStateSchema,
        out_of_date: z.boolean(),
      }),
    )
    .default([]),
});

export type MissingMonth = z.infer<typeof exportRefusedRow>["months"][number];
