import { z } from "zod";

import {
  bankAccountAddedSchema,
  bankComparisonSchema,
  bankEvidenceChangedSchema,
  bankEvidenceSchema,
  bankRefusalSchema,
  bankStatementWithdrawnSchema,
  rangesOf,
} from "./bank-answer";

import type { BankReading } from "./bank-answer";
import type { BankStatementRow } from "./bank-reading";
import type { JsonObject } from "@asym/database/types";

const settledRow = {
  outcome: z.enum(["applied", "exact_replay"]),
  legal_entity_id: z.string(),
};

const accountRow = z
  .object({
    bank_account_id: z.string(),
    label: z.string(),
    last4: z.string().nullable(),
    currency: z.string(),
  })
  .transform((row) => ({
    bankAccountId: row.bank_account_id,
    label: row.label,
    last4: row.last4,
    currency: row.currency,
  }));

const statementRow = z
  .object({
    statement_id: z.string(),
    bank_account_id: z.string(),
    file_id: z.string(),
    first_date: z.string(),
    last_date: z.string(),
    row_count: z.number(),
    new_count: z.number(),
    changed_count: z.number(),
    already_count: z.number(),
    left_out_count: z.number(),
    left_out_rows: z.array(z.number()),
    imported_at: z.string(),
    imported_by_name: z.string().nullable(),
    standing: z.string(),
    withdrawal_reason: z.string().nullable(),
  })
  .transform((row) => ({
    statementId: row.statement_id,
    bankAccountId: row.bank_account_id,
    fileId: row.file_id,
    firstDate: row.first_date,
    lastDate: row.last_date,
    rowCount: row.row_count,
    newCount: row.new_count,
    changedCount: row.changed_count,
    alreadyCount: row.already_count,
    leftOutCount: row.left_out_count,
    leftOutRanges: rangesOf(row.left_out_rows),
    importedAt: row.imported_at,
    importedByName: row.imported_by_name,
    standing: row.standing,
    withdrawalReason: row.withdrawal_reason,
  }));

const observationRow = z
  .object({
    observation_id: z.string(),
    bank_account_id: z.string(),
    source_lane: z.string(),
    standing: z.string(),
    booking_status: z.string(),
    can_confirm_match: z.boolean(),
    bank_date: z.string(),
    direction: z.string(),
    amount_minor: z.number(),
    currency: z.string(),
    description: z.string().nullable(),
    explanation: z.string().nullable(),
    withdrawal_reason: z.string().nullable(),
    statement_id: z.string().nullable(),
    row_number: z.number().nullable(),
    recorded_at: z.string(),
    recorded_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    observationId: row.observation_id,
    bankAccountId: row.bank_account_id,
    sourceLane: row.source_lane,
    standing: row.standing,
    bookingStatus: row.booking_status,
    canConfirmMatch: row.can_confirm_match,
    bankDate: row.bank_date,
    direction: row.direction,
    amountMinor: row.amount_minor,
    currency: row.currency,
    description: row.description,
    explanation: row.explanation,
    withdrawalReason: row.withdrawal_reason,
    statementId: row.statement_id,
    rowNumber: row.row_number,
    recordedAt: row.recorded_at,
    recordedByName: row.recorded_by_name,
  }));

export const bankEvidenceRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    today: z.string(),
    accounts: z.array(accountRow),
    statements: z.array(statementRow),
    observations: z.array(observationRow),
    has_more: z.boolean(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    today: row.today,
    accounts: row.accounts,
    statements: row.statements,
    observations: row.observations,
    hasMore: row.has_more,
  }))
  .pipe(bankEvidenceSchema.omit({ filesCanBeAdded: true }));

const shownRow = z
  .object({
    row: z.number(),
    bank_date: z.string(),
    direction: z.string(),
    amount_minor: z.number(),
    booking_status: z.string(),
    description: z.string().nullable(),
  })
  .transform((row) => ({
    row: row.row,
    bankDate: row.bank_date,
    direction: row.direction,
    amountMinor: row.amount_minor,
    bookingStatus: row.booking_status,
    description: row.description,
  }));

const overlapRow = z
  .object({
    statement_id: z.string(),
    first_date: z.string(),
    last_date: z.string(),
    new_inside_count: z.number(),
    new_inside_rows: z.array(z.number()),
    missing_inside_count: z.number(),
  })
  .transform((row) => ({
    statementId: row.statement_id,
    firstDate: row.first_date,
    lastDate: row.last_date,
    newInsideCount: row.new_inside_count,
    newInsideRows: row.new_inside_rows,
    missingInsideCount: row.missing_inside_count,
  }));

export const bankComparisonRow = z
  .object({
    outcome: z.literal("found"),
    comparison_sha256: z.string(),
    first_date: z.string(),
    last_date: z.string(),
    new_count: z.number(),
    already_count: z.number(),
    changed_count: z.number(),
    let_go_count: z.number(),
    changed_rows: z.array(shownRow),
    edge_count: z.number(),
    edge_rows: z.array(shownRow),
    already_ranges: z.array(z.array(z.number())),
    overlaps: z.array(overlapRow),
  })
  .transform((row) => ({
    comparisonSha256: row.comparison_sha256,
    firstDate: row.first_date,
    lastDate: row.last_date,
    newCount: row.new_count,
    alreadyCount: row.already_count,
    changedCount: row.changed_count,
    letGoCount: row.let_go_count,
    changedRows: row.changed_rows,
    edgeCount: row.edge_count,
    edgeRows: row.edge_rows,
    alreadyRanges: row.already_ranges,
    overlaps: row.overlaps,
  }))
  .pipe(bankComparisonSchema);

export const alreadyImportedRow = z
  .object({
    outcome: z.literal("already_imported"),
    statement_id: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    statementId: row.statement_id,
  }));

export const rowHereTwiceRow = z
  .object({
    outcome: z.literal("row_here_twice"),
    row: z.number(),
    statement_id: z.string(),
    first_date: z.string(),
    last_date: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    row: row.row,
    statementId: row.statement_id,
    firstDate: row.first_date,
    lastDate: row.last_date,
  }));

export const bankImportedRow = z
  .object({
    ...settledRow,
    statement_id: z.string(),
    row_count: z.number(),
    new_count: z.number(),
    changed_count: z.number(),
    already_count: z.number(),
    left_out_count: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    statementId: row.statement_id,
    rowCount: row.row_count,
    newCount: row.new_count,
    changedCount: row.changed_count,
    alreadyCount: row.already_count,
    leftOutCount: row.left_out_count,
  }));

export const bankAccountAddedRow = z
  .object({ ...settledRow, bank_account_id: z.string() })
  .transform((row) => ({
    outcome: row.outcome,
    bankAccountId: row.bank_account_id,
  }))
  .pipe(bankAccountAddedSchema);

export const bankStatementWithdrawnRow = z
  .object({
    ...settledRow,
    statement_id: z.string(),
    withdrawn_count: z.number(),
    restored_count: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    statementId: row.statement_id,
    withdrawnCount: row.withdrawn_count,
    restoredCount: row.restored_count,
  }))
  .pipe(bankStatementWithdrawnSchema);

export const bankEvidenceChangedRow = z
  .object({ ...settledRow, observation_id: z.string() })
  .transform((row) => ({
    outcome: row.outcome,
    observationId: row.observation_id,
  }))
  .pipe(bankEvidenceChangedSchema);

export const bankRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: bankRefusalSchema,
});

export const bankRowsArgument = (
  rows: readonly BankStatementRow[],
): JsonObject[] => rows.map((row) => ({ ...row }));

export const bankReadingArgument = ({
  layout: { separator, headerRow, encoding },
  amount,
  status,
  ...reading
}: BankReading): JsonObject => ({
  ...reading,
  layout: { separator, headerRow, encoding: encoding ?? null },
  amount: { ...amount },
  status: { ...status },
});
