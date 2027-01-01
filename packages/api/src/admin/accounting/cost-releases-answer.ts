import { z } from "zod";

import { bookHoldSchema, policyBlockSchema } from "./answer";
import { CORRECTION_TREATMENTS } from "./corrections-answer";
import { transactionClassSchema } from "./payouts-answer";
import { PERIOD_STATES } from "./periods-answer";
import { COST_EVENTS, COST_ROLES } from "./processor-costs";
import {
  RELEASE_BLOCKED,
  recordedLineSchema,
  releaseHeldSchema,
} from "./releases-answer";

import type { ReleaseBlock } from "./releases-answer";

export const COST_LIMIT = 100;

export const COST_STATES = ["in", "choose", "waits", "held"] as const;

export type CostState = (typeof COST_STATES)[number];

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

export const LATE_COSTS = [
  ...bookHoldSchema.options,
  "cost_date_not_usable",
  "choice_needs_permission",
  "correction_rules_not_confirmed",
  "month_soft_closed",
  "month_must_be_reopened",
  "policy_names_no_treatment",
  "no_open_month",
  "later_fiscal_year",
  "several_ways",
] as const;

export type LateCost = (typeof LATE_COSTS)[number];

const treatmentSchema = z.enum(CORRECTION_TREATMENTS);

export type CostTreatment = z.infer<typeof treatmentSchema>;

export const costTreatmentSchema = treatmentSchema.nullable();

export const costIdsSchema = z
  .array(z.guid())
  .min(1)
  .max(COST_LIMIT)
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
  );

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
  state: z.enum(COST_STATES),
  reason: z.enum([...UNREAD_COSTS, ...LATE_COSTS]).nullable(),
  happenedOn: z.iso.date(),
  recordedOn: z.iso.date(),
  accountingDate: z.iso.date().nullable(),
});

export type ReviewedCost = z.infer<typeof reviewedCostSchema>;

const decisionSchema = z.object({
  state: z.enum(["ready", "choose", "waits"]),
  reason: z.enum(LATE_COSTS).nullable(),
  treatment: treatmentSchema.nullable(),
  treatments: z.array(treatmentSchema),
  firstOpenMonth: z.iso.date().nullable(),
});

export type CostDecision = z.infer<typeof decisionSchema>;

export const costReviewSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  inTheOpening: z.number().int().nonnegative(),
  inOtherCurrency: z.number().int().nonnegative(),
  evidence: z.object({
    accounts: z.number().int().nonnegative(),
    knownUntil: z.string().nullable(),
  }),
  limit: z.number().int().positive(),
  stoppedBy: z.literal("costs").nullable(),
  nextAfter: z.string().nullable(),
  mayRelease: z.boolean(),
  mayChoose: z.boolean(),
  months: z.array(
    z.object({
      monthStart: z.iso.date(),
      state: z.enum(PERIOD_STATES),
      costs: z.number().int().positive(),
    }),
  ),
  monthStart: z.iso.date().nullable(),
  periodStart: z.iso.date().nullable(),
  periodState: z.enum(PERIOD_STATES).nullable(),
  decision: decisionSchema.nullable(),
  policyVersion: z.number().int().positive().nullable(),
  correctionVersion: z.number().int().positive().nullable(),
  blocks: z.array(releaseHeldSchema),
  costs: z.array(reviewedCostSchema),
  recorded: z.array(recordedLineSchema),
  reviewSha256: z.string().length(64).nullable(),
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
