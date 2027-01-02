import { z } from "zod";

import { bookHoldSchema, policyBlockSchema } from "./answer";
import {
  CORRECTION_TREATMENTS,
  REFUND_EVENTS,
  disputeStepSchema,
} from "./corrections-answer";
import { PERIOD_STATES } from "./periods-answer";
import {
  LEFT_OUT_REASONS,
  RELEASE_BLOCKED,
  RELEASE_ROLES,
  recordedLineSchema,
  releaseHeldSchema,
  shortfallSchema,
} from "./releases-answer";

import { bookedEntrySchema } from "./settle-money-facts";

import type { ReleaseBlock } from "./releases-answer";

export const REFUND_LIMIT = 100;

export const REFUND_STATES = [
  "in",
  "choose",
  "waits",
  "held",
  "excluded",
  "released",
] as const;

export type RefundState = (typeof REFUND_STATES)[number];

export const REFUND_REASONS = [
  ...LEFT_OUT_REASONS,
  ...bookHoldSchema.options,
  "gift_not_released",
  "gift_not_in_the_books",
  "refund_not_released",
  "refund_not_in_the_books",
  "refund_day_not_known",
  "refund_lines_not_known",
  "refund_in_the_opening",
  "opening_restriction_unknown",
  "returned_after_the_opening",
  "nothing_left",
  "settled_by_hand",
  "another_refund_first",
  "dispute_rules_not_confirmed",
  "dispute_loss_not_recorded",
  "dispute_before_the_gift",
  "dispute_in_the_opening",
  "dispute_above_the_gift",
  "dispute_step_first",
  "refund_in_another_month",
  "refund_date_not_usable",
  "choice_needs_permission",
  "correction_rules_not_confirmed",
  "month_soft_closed",
  "month_must_be_reopened",
  "policy_names_no_treatment",
  "no_open_month",
  "later_fiscal_year",
  "several_ways",
] as const;

export type RefundReason = (typeof REFUND_REASONS)[number];

const treatmentSchema = z.enum(CORRECTION_TREATMENTS);

export type RefundTreatment = z.infer<typeof treatmentSchema>;

export const refundChoiceSchema = z.strictObject({
  refundId: z.guid(),
  treatment: treatmentSchema.nullable(),
});

export type RefundChoice = z.infer<typeof refundChoiceSchema>;

export const refundChoicesSchema = z
  .array(refundChoiceSchema)
  .max(REFUND_LIMIT)
  .refine(
    (refunds) =>
      new Set(refunds.map(({ refundId }) => refundId.toLowerCase())).size ===
      refunds.length,
  );

const cents = z.number().int();

const reviewedRefundSchema = z.object({
  refundId: z.string(),
  event: z.enum(REFUND_EVENTS),
  postedGiftId: z.string(),
  contributionId: z.string().nullable(),
  giftDate: z.iso.date(),
  giftEntryId: z.string().nullable(),
  amount: cents.nonnegative(),
  currency: z.string(),
  state: z.enum(REFUND_STATES),
  reason: z.enum(REFUND_REASONS).nullable(),
  inTheWay: bookedEntrySchema.nullable().default(null),
  happenedOn: z.iso.date().nullable(),
  recordedOn: z.iso.date().nullable(),
  accountingDate: z.iso.date().nullable(),
  treatment: treatmentSchema.nullable(),
  treatments: z.array(treatmentSchema),
  firstOpenMonth: z.iso.date().nullable(),
  dispute: disputeStepSchema
    .extend({
      moves: z
        .array(
          z.object({
            fromFundId: z.string(),
            fromFundName: z.string().nullable(),
            fundId: z.string(),
            fundName: z.string().nullable(),
            amount: cents.positive(),
          }),
        )
        .optional(),
      comesBack: z
        .object({ moneyId: z.string(), amount: cents.positive() })
        .optional(),
    })
    .nullable(),
  recorded: z.array(
    z.object({
      accountRole: z.enum(RELEASE_ROLES),
      fundId: z.string(),
      amount: cents,
    }),
  ),
});

export type ReviewedRefund = z.infer<typeof reviewedRefundSchema>;

export const refundReviewSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  inTheOpening: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  stoppedBy: z.enum(["refunds", "lines"]).nullable(),
  nextAfter: z.string().nullable(),
  mayRelease: z.boolean(),
  mayChoose: z.boolean(),
  months: z.array(
    z.object({
      periodStart: z.iso.date(),
      state: z.enum(PERIOD_STATES),
      refunds: z.number().int().positive(),
    }),
  ),
  periodStart: z.iso.date().nullable(),
  periodState: z.enum(PERIOD_STATES).nullable(),
  policyVersion: z.number().int().positive().nullable(),
  correctionVersion: z.number().int().positive().nullable(),
  mappingVersion: z.number().int().positive().nullable(),
  blocks: z.array(releaseHeldSchema),
  refunds: z.array(reviewedRefundSchema),
  recorded: z.array(recordedLineSchema),
  shortfalls: z.array(shortfallSchema),
  reviewSha256: z.string().length(64).nullable(),
});

export type RefundReview = z.infer<typeof refundReviewSchema>;

export const refundReviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), review: refundReviewSchema }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type RefundReviewAnswer = z.infer<typeof refundReviewAnswerSchema>;

const NEWEST_RULES =
  "The rules for your gifts don’t say yet which date a refund gets. Confirm the newest rules under “How your books record gifts”.";

export const REFUND_RELEASE_BLOCKED: Record<ReleaseBlock, string> = {
  ...RELEASE_BLOCKED,
  setup_not_started: "Start accounting setup before you release refunds.",
  event_not_covered: NEWEST_RULES,
  event_excluded: "Your rules keep refunds out of these books.",
  event_unknown: NEWEST_RULES,
  event_date_not_covered: NEWEST_RULES,
};

export const REFUNDS_CHANGED =
  "Something changed since you looked, so nothing was released or posted. Check what it says now.";
