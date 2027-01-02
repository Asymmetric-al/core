import { z } from "zod";

import { policyBlockSchema } from "./answer";
import {
  EVIDENCE_STATES,
  LATE_MONTHS,
  evidenceMonthSchema,
  evidenceReviewSchema,
  monthDecisionSchema,
} from "./evidence-review-answer";
import { transactionClassSchema } from "./payouts-answer";
import { COST_EVENTS, COST_ROLES } from "./processor-costs";
import { RELEASE_BLOCKED } from "./releases-answer";
import { BOOKED_ALREADY, bookedEntrySchema } from "./settle-money-facts";

import type { ReleaseBlock } from "./releases-answer";

export const UNREAD_COSTS = [
  "cost_not_read",
  "cost_unknown_kind",
  "cost_unknown_part",
  "cost_transfer_conflict",
  "cost_two_costs",
  "cost_repeated_part",
  "cost_mixed_signs",
  "cost_fee_differs",
  "cost_other_currency",
] as const;

export type UnreadCost = (typeof UNREAD_COSTS)[number];

export const LATE_COSTS = [...LATE_MONTHS, "cost_date_not_usable"] as const;

export type LateCost = (typeof LATE_COSTS)[number];

const cents = z.number().int();

const reviewedCostSchema = z.object({
  costId: z.string(),
  componentId: z.string(),
  sourceId: z.string().nullable(),
  sourceKind: z.string().nullable(),
  class: transactionClassSchema,
  event: z.enum(COST_EVENTS).nullable(),
  accountRole: z.enum(COST_ROLES).nullable(),
  amount: cents.positive().nullable(),
  whole: cents.nullable(),
  bookedBefore: cents,
  state: z.enum(EVIDENCE_STATES),
  reason: z
    .enum([...UNREAD_COSTS, ...BOOKED_ALREADY, ...LATE_COSTS])
    .nullable(),
  inTheWay: bookedEntrySchema.nullable().default(null),
  happenedOn: z.iso.date(),
  recordedOn: z.iso.date(),
  accountingDate: z.iso.date().nullable(),
});

export type ReviewedCost = z.infer<typeof reviewedCostSchema>;

const decisionSchema = monthDecisionSchema(z.enum(LATE_COSTS));

export type CostDecision = z.infer<typeof decisionSchema>;

export const costReviewSchema = evidenceReviewSchema.extend({
  stoppedBy: z.literal("costs").nullable(),
  months: z.array(
    evidenceMonthSchema.extend({ costs: z.number().int().positive() }),
  ),
  decision: decisionSchema.nullable(),
  costs: z.array(reviewedCostSchema),
});

export type CostReview = z.infer<typeof costReviewSchema>;

export const costReviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), review: costReviewSchema }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type CostReviewAnswer = z.infer<typeof costReviewAnswerSchema>;

export const COST_RELEASE_BLOCKED: Record<ReleaseBlock, string> = {
  ...RELEASE_BLOCKED,
  setup_not_started: "Start accounting setup before you release fees.",
};

export const COSTS_CHANGED =
  "Something changed since you looked, so nothing was released or posted. Check what it says now.";
