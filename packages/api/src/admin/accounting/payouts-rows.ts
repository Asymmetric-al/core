import { z } from "zod";

import { payoutDetailSchema, payoutsSchema } from "./payouts-answer";

const payoutRow = z
  .object({
    payout_id: z.string(),
    amount_minor: z.number(),
    currency: z.string(),
    status: z.string(),
    failure_code: z.string().nullable(),
    is_reversal: z.boolean(),
    was_reversed: z.boolean(),
    livemode: z.boolean(),
    created_at: z.string(),
    arrival_date: z.string(),
    state: z.string(),
    problems: z.array(z.string()),
    difference_minor: z.number().nullable(),
    transaction_count: z.number().nullable(),
    read_at: z.string().nullable(),
    unread_since: z.string().nullable(),
    bank_difference_minor: z.number().nullable(),
  })
  .transform((row) => ({
    payoutId: row.payout_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    status: row.status,
    failureCode: row.failure_code,
    isReversal: row.is_reversal,
    wasReversed: row.was_reversed,
    livemode: row.livemode,
    createdAt: row.created_at,
    arrivalDate: row.arrival_date,
    state: row.state,
    problems: row.problems,
    differenceMinor: row.difference_minor,
    transactionCount: row.transaction_count,
    readAt: row.read_at,
    unreadSince: row.unread_since,
    bankDifferenceMinor: row.bank_difference_minor,
  }));

const readingRow = z
  .object({
    livemode: z.boolean(),
    last_complete_at: z.string().nullable(),
    complete_until: z.string().nullable(),
    failure_class: z.string().nullable(),
  })
  .transform((row) => ({
    livemode: row.livemode,
    lastCompleteAt: row.last_complete_at,
    completeUntil: row.complete_until,
    failure: row.failure_class,
  }));

export const payoutsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    readings: z.array(readingRow),
    payouts: z.array(payoutRow),
    has_more: z.boolean(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    readings: row.readings,
    payouts: row.payouts,
    hasMore: row.has_more,
  }))
  .pipe(payoutsSchema);

const fundRow = z
  .object({
    fund_id: z.string().nullable(),
    name: z.string().nullable(),
    gifts_minor: z.number(),
    refunds_minor: z.number(),
    disputes_minor: z.number(),
    total_minor: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    name: row.name,
    giftsMinor: row.gifts_minor,
    refundsMinor: row.refunds_minor,
    disputesMinor: row.disputes_minor,
    totalMinor: row.total_minor,
  }));

const unattributedRow = z
  .object({ reason: z.string(), count: z.number(), amount_minor: z.number() })
  .transform((row) => ({
    reason: row.reason,
    count: row.count,
    amountMinor: row.amount_minor,
  }));

const otherRow = z
  .object({
    class: z.string().nullable(),
    count: z.number(),
    amount_minor: z.number(),
  })
  .transform((row) => ({
    class: row.class,
    count: row.count,
    amountMinor: row.amount_minor,
  }));

const partRow = z
  .object({
    fund_id: z.string().nullable(),
    name: z.string().nullable(),
    amount_minor: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    name: row.name,
    amountMinor: row.amount_minor,
  }));

const transactionRow = z
  .object({
    transaction_id: z.string(),
    created_at: z.string(),
    class: z.string().nullable(),
    type: z.string(),
    reporting_category: z.string(),
    currency: z.string(),
    amount_minor: z.number(),
    fee_minor: z.number(),
    contribution_id: z.string().nullable(),
    reason: z.string().nullable(),
    parts: z.array(partRow),
  })
  .transform((row) => ({
    transactionId: row.transaction_id,
    createdAt: row.created_at,
    class: row.class,
    type: row.type,
    reportingCategory: row.reporting_category,
    currency: row.currency,
    amountMinor: row.amount_minor,
    feeMinor: row.fee_minor,
    contributionId: row.contribution_id,
    reason: row.reason,
    parts: row.parts,
  }));

const compositionRow = z
  .object({
    funds: z.array(fundRow),
    unattributed: z.array(unattributedRow),
    transaction_fees_minor: z.number(),
    own_fees_minor: z.number(),
    other: z.array(otherRow),
    other_currency_count: z.number(),
    transactions: z.array(transactionRow),
    next_after: z.string().nullable(),
  })
  .transform((row) => ({
    funds: row.funds,
    unattributed: row.unattributed,
    transactionFeesMinor: row.transaction_fees_minor,
    ownFeesMinor: row.own_fees_minor,
    other: row.other,
    otherCurrencyCount: row.other_currency_count,
    transactions: row.transactions,
    nextAfter: row.next_after,
  }));

const bankLineRow = z
  .object({
    observation_id: z.string(),
    bank_account: z.string(),
    bank_date: z.string(),
    amount_minor: z.number(),
    difference_minor: z.number(),
  })
  .transform((row) => ({
    observationId: row.observation_id,
    bankAccount: row.bank_account,
    bankDate: row.bank_date,
    amountMinor: row.amount_minor,
    differenceMinor: row.difference_minor,
  }));

const costEvidenceRow = z
  .object({
    cost_count: z.number(),
    missing: z.number(),
    differs: z.number(),
    unclassified: z.number(),
    total_minor: z.number().nullable(),
  })
  .transform((row) => ({
    costCount: row.cost_count,
    missing: row.missing,
    differs: row.differs,
    unclassified: row.unclassified,
    totalMinor: row.total_minor,
  }));

const balanceGroupRow = z
  .object({
    class: z.string().nullable(),
    count: z.number(),
    amount_minor: z.number(),
    fee_minor: z.number(),
    net_minor: z.number(),
    example: z
      .object({ type: z.string(), reporting_category: z.string() })
      .optional(),
  })
  .transform((row) => ({
    class: row.class,
    count: row.count,
    amountMinor: row.amount_minor,
    feeMinor: row.fee_minor,
    netMinor: row.net_minor,
    ...(row.example && {
      example: {
        type: row.example.type,
        reportingCategory: row.example.reporting_category,
      },
    }),
  }));

const balanceWindowRow = z
  .object({
    mode: z.string(),
    currency: z.string(),
    balance_type: z.string(),
    from_at: z.string(),
    until_at: z.string(),
    read_at: z.string(),
    pages: z.number(),
    movement_count: z.number(),
    amount_minor: z.number(),
    fee_minor: z.number(),
    net_minor: z.number(),
    unclassified: z.number(),
    classifications: z.array(balanceGroupRow),
  })
  .transform((row) => ({
    mode: row.mode,
    currency: row.currency,
    balanceType: row.balance_type,
    fromAt: row.from_at,
    untilAt: row.until_at,
    readAt: row.read_at,
    pages: row.pages,
    movementCount: row.movement_count,
    amountMinor: row.amount_minor,
    feeMinor: row.fee_minor,
    netMinor: row.net_minor,
    unclassified: row.unclassified,
    classifications: row.classifications,
  }));

const payoutInBooksRow = z
  .object({
    opening: z.string().nullable(),
    steps: z.array(
      z
        .object({
          event: z.string(),
          entry_id: z.string(),
          entry_date: z.string(),
          by_hand: z.boolean(),
        })
        .transform((step) => ({
          event: step.event,
          entryId: step.entry_id,
          entryDate: step.entry_date,
          byHand: step.by_hand,
        })),
    ),
  })
  .nullish();

export const payoutDetailRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    payout: payoutRow,
    composition: compositionRow.nullable(),
    cost_evidence: costEvidenceRow.nullish(),
    balance_window: balanceWindowRow.nullish(),
    in_books: payoutInBooksRow,
    bank_account_count: z.number(),
    bank_lines: z.array(bankLineRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    payout: row.payout,
    composition: row.composition,
    ...(row.balance_window !== undefined && {
      balanceWindow: row.balance_window,
    }),
    ...(row.in_books !== undefined && { inBooks: row.in_books }),
    ...(row.cost_evidence !== undefined && {
      costEvidence: row.cost_evidence,
    }),
    bankAccountCount: row.bank_account_count,
    bankLines: row.bank_lines,
  }))
  .pipe(payoutDetailSchema);
