import { z } from "zod";

import {
  evidenceMonthColumns,
  evidenceReviewOf,
  evidenceReviewRow,
} from "./evidence-review-rows";
import { payoutReviewSchema } from "./payout-releases-answer";

const shareRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    amount: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    amount: row.amount,
  }));

const reviewedPayoutRow = z
  .object({
    fact_id: z.string(),
    payout_id: z.string(),
    event: z.string(),
    amount: z.number(),
    from_the_opening: z.number().nullable(),
    by_balance: z
      .object({ held: z.number().nullable(), rule: z.string().nullable() })
      .nullable(),
    reverses_payout_id: z.string().nullable(),
    failure_code: z.string().nullable(),
    state: z.string(),
    reason: z.string().nullable(),
    waits: z.array(
      z.object({
        reason: z.string(),
        count: z.number(),
        amount: z.number(),
        gift: z.string().optional(),
      }),
    ),
    shares: z.array(shareRow),
    by_hand: z
      .object({ because: z.string(), known: z.array(shareRow) })
      .nullable(),
    bank: z
      .object({
        label: z.string(),
        last4: z.string().nullable(),
        number: z.string().nullable(),
        name: z.string(),
      })
      .nullable(),
    reconciled_until: z.string().nullable(),
    happened_on: z.string(),
    recorded_on: z.string(),
    accounting_date: z.string().nullable(),
  })
  .transform((row) => ({
    factId: row.fact_id,
    payoutId: row.payout_id,
    event: row.event,
    amount: row.amount,
    fromTheOpening: row.from_the_opening,
    byBalance: row.by_balance,
    reversesPayoutId: row.reverses_payout_id,
    failureCode: row.failure_code,
    state: row.state,
    reason: row.reason,
    waits: row.waits,
    shares: row.shares,
    byHand: row.by_hand,
    bank: row.bank,
    reconciledUntil: row.reconciled_until,
    happenedOn: row.happened_on,
    recordedOn: row.recorded_on,
    accountingDate: row.accounting_date,
  }));

export const payoutReviewRow = evidenceReviewRow
  .extend({
    months: z.array(
      z
        .object({ ...evidenceMonthColumns, payouts: z.number() })
        .transform(({ month_start: monthStart, ...month }) => ({
          monthStart,
          ...month,
        })),
    ),
    payouts: z.array(reviewedPayoutRow),
  })
  .transform((row) => ({
    ...evidenceReviewOf(row),
    months: row.months,
    payouts: row.payouts,
  }))
  .pipe(payoutReviewSchema);
