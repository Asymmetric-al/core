import { z } from "zod";

import { policyBlockSchema } from "./answer";
import {
  EVIDENCE_STATES,
  LATE_MONTHS,
  evidenceMonthSchema,
  evidenceReviewSchema,
  monthDecisionSchema,
} from "./evidence-review-answer";
import { BY_HAND_CAUSES, PAYOUT_EVENTS } from "./processor-payouts";
import { RELEASE_BLOCKED } from "./releases-answer";

import type { ReleaseBlock } from "./releases-answer";

export const MOVEMENT_WAITS = [
  "already_taken",
  "other_currency",
  "before_the_opening",
  "movement_not_ready",
  "opening_gift_unknown",
  "payment_failed",
  "identity_differs",
  "repeated",
  "not_in_giving",
  "gift_given_back",
  "cost_not_ready",
  "cost_not_released",
  "payout_not_released",
  "gift_not_posted",
  "amount_differs",
  "gift_not_released",
  "refund_not_released",
  "dispute_not_released",
  "dispute_above_gift",
] as const;

export type MovementWait = (typeof MOVEMENT_WAITS)[number];

export const PAYOUT_WAITS = [
  "original_not_released",
  "payout_gone",
  "payout_not_read",
  "payout_waiting",
  "payout_differs",
  "payout_unknown_kind",
  "movements_waiting",
  "balance_not_read",
  "balance_differs",
  "later_payout_booked",
  "opening_holds_less",
  "payout_crosses_the_opening",
  "payout_arrival_unclear",
  "payout_not_left",
  "destination_missing",
  "destination_not_linked",
  "bank_not_in_books",
  "bank_account_retired",
  "bank_money_moved",
  "return_not_read",
  "amount_differs",
  "too_many_funds",
  "bank_balance_reconciled",
] as const;

export type PayoutWait = (typeof PAYOUT_WAITS)[number];

export const BALANCE_RULES = ["shared", "swept"] as const;

export type BalanceRule = (typeof BALANCE_RULES)[number];

export const LATE_PAYOUTS = [...LATE_MONTHS, "payout_date_not_usable"] as const;

export type LatePayout = (typeof LATE_PAYOUTS)[number];

const cents = z.number().int();

const payoutShareSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  amount: cents,
});

export type PayoutShare = z.infer<typeof payoutShareSchema>;

const reviewedPayoutSchema = z.object({
  factId: z.string(),
  payoutId: z.string(),
  event: z.enum(PAYOUT_EVENTS),
  amount: cents,
  fromTheOpening: cents.nullable(),
  byBalance: z
    .object({
      held: cents.nullable(),
      rule: z.enum(BALANCE_RULES).nullable(),
    })
    .nullable(),
  reversesPayoutId: z.string().nullable(),
  failureCode: z.string().nullable(),
  state: z.enum(EVIDENCE_STATES),
  reason: z.enum([...PAYOUT_WAITS, ...LATE_PAYOUTS]).nullable(),
  waits: z.array(
    z.object({
      reason: z.enum(MOVEMENT_WAITS),
      gift: z.string().optional(),
      count: z.number().int().positive(),
      amount: cents,
    }),
  ),
  shares: z.array(payoutShareSchema),
  byHand: z
    .object({
      because: z.enum(BY_HAND_CAUSES),
      known: z.array(payoutShareSchema),
    })
    .nullable(),
  bank: z
    .object({
      label: z.string(),
      last4: z.string().nullable(),
      number: z.string().nullable(),
      name: z.string(),
    })
    .nullable(),
  reconciledUntil: z.iso.date().nullable(),
  happenedOn: z.iso.date(),
  recordedOn: z.iso.date(),
  accountingDate: z.iso.date().nullable(),
});

export type ReviewedPayout = z.infer<typeof reviewedPayoutSchema>;

export const payoutDecisionSchema = monthDecisionSchema(z.enum(LATE_PAYOUTS));

export type PayoutDecision = z.infer<typeof payoutDecisionSchema>;

export const payoutReviewSchema = evidenceReviewSchema.extend({
  stoppedBy: z.enum(["payouts", "lines"]).nullable(),
  months: z.array(
    evidenceMonthSchema.extend({ payouts: z.number().int().positive() }),
  ),
  decision: payoutDecisionSchema.nullable(),
  payouts: z.array(reviewedPayoutSchema),
});

export type PayoutReview = z.infer<typeof payoutReviewSchema>;

export const payoutReviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), review: payoutReviewSchema }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type PayoutReviewAnswer = z.infer<typeof payoutReviewAnswerSchema>;

export const PAYOUT_RELEASE_BLOCKED: Record<ReleaseBlock, string> = {
  ...RELEASE_BLOCKED,
  setup_not_started: "Start accounting setup before you release payouts.",
};

export const PAYOUTS_CHANGED =
  "Something changed since you looked, so nothing was released or posted. Check what it says now.";
