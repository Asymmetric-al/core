import { z } from "zod";

import { bookHoldSchema } from "./answer";
import { CORRECTION_TREATMENTS } from "./corrections-answer";
import { PERIOD_STATES } from "./periods-answer";
import { recordedLineSchema, releaseHeldSchema } from "./releases-answer";

export const EVIDENCE_LIMIT = 100;

export const EVIDENCE_STATES = ["in", "choose", "waits", "held"] as const;

export const LATE_MONTHS = [
  ...bookHoldSchema.options,
  "choice_needs_permission",
  "correction_rules_not_confirmed",
  "month_soft_closed",
  "month_must_be_reopened",
  "policy_names_no_treatment",
  "no_open_month",
  "later_fiscal_year",
  "several_ways",
] as const;

export type LateMonth = (typeof LATE_MONTHS)[number];

const treatmentSchema = z.enum(CORRECTION_TREATMENTS);

export type MonthTreatment = z.infer<typeof treatmentSchema>;

export const monthTreatmentSchema = treatmentSchema.nullable();

export const factIdsSchema = z
  .array(z.guid())
  .min(1)
  .max(EVIDENCE_LIMIT)
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
  );

export const monthDecisionSchema = <Reason extends string>(
  reason: z.ZodType<Reason, Reason>,
) =>
  z.object({
    state: z.enum(["ready", "choose", "waits"]),
    reason: reason.nullable(),
    treatment: treatmentSchema.nullable(),
    treatments: z.array(treatmentSchema),
    firstOpenMonth: z.iso.date().nullable(),
  });

export type MonthDecision<Reason extends string> = z.infer<
  ReturnType<typeof monthDecisionSchema<Reason>>
>;

export const evidenceMonthSchema = z.object({
  monthStart: z.iso.date(),
  state: z.enum(PERIOD_STATES),
});

export const evidenceReviewSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  inTheOpening: z.number().int().nonnegative(),
  inOtherCurrency: z.number().int().nonnegative(),
  evidence: z.object({
    accounts: z.number().int().nonnegative(),
    knownUntil: z.string().nullable(),
  }),
  limit: z.number().int().positive(),
  nextAfter: z.string().nullable(),
  mayRelease: z.boolean(),
  mayChoose: z.boolean(),
  monthStart: z.iso.date().nullable(),
  periodStart: z.iso.date().nullable(),
  periodState: z.enum(PERIOD_STATES).nullable(),
  policyVersion: z.number().int().positive().nullable(),
  correctionVersion: z.number().int().positive().nullable(),
  blocks: z.array(releaseHeldSchema),
  recorded: z.array(recordedLineSchema),
  reviewSha256: z.string().length(64).nullable(),
});

export type EvidenceReview = z.infer<typeof evidenceReviewSchema>;
