import { z } from "zod";

import { bookHoldSchema, policyBlockSchema } from "./answer";

export const CORRECTIONS_SOURCE = "corrections";

export const CORRECTIONS_CONTRACT_VERSION = 1;

export const OWN_RULES_CAUSE = "accounting_policy_or_mapping_correction";

export const CORRECTION_CAUSES = {
  subsequent_economic_event: "policy",
  source_fact_correction: "policy",
  [OWN_RULES_CAUSE]: "policy",
  delivery_duplicate_or_omission: "provider",
  provider_record_drift: "provider",
  potential_prior_period_error: "accountant",
} as const;

export const HARD_CLOSED_ANSWERS = [
  "first_open_month",
  "reopen_own_month",
  "either_first_open_month_suggested",
  "accountant_decides",
] as const;

export const BEFORE_OPENING_ANSWERS = [
  "first_open_month",
  "accountant_decides",
] as const;

export const correctionChoicesSchema = z.strictObject({
  hardClosedMonth: z.enum(HARD_CLOSED_ANSWERS),
  beforeOpening: z.enum(BEFORE_OPENING_ANSWERS),
});

export type CorrectionChoices = z.infer<typeof correctionChoicesSchema>;

export const CORRECTION_TREATMENTS = [
  "own_date",
  "first_open_month",
  "reopen_own_month",
] as const;

export const DISPUTE_EVENTS = [
  "dispute_opened",
  "dispute_won",
  "dispute_called_off",
  "dispute_lost",
  "dispute_lost_more",
  "dispute_won_after_loss",
] as const;

export type DisputeEvent = (typeof DISPUTE_EVENTS)[number];

export const REFUND_EVENTS = [
  "refund",
  "refund_returned",
  ...DISPUTE_EVENTS,
] as const;

export type RefundEvent = (typeof REFUND_EVENTS)[number];

export const refundDatesSchema = z.object({
  happenedOn: z.iso.date(),
  recordedOn: z.iso.date(),
  accountingDate: z.iso.date(),
  treatment: z.enum(CORRECTION_TREATMENTS),
});

export type RefundDates = z.infer<typeof refundDatesSchema>;

export const disputeStepSchema = z.object({
  id: z.string(),
  step: z.number().int().positive(),
  disputed: z.number().int().positive(),
  aboveTheGift: z.number().int().nonnegative(),
});

export type DisputeStep = z.infer<typeof disputeStepSchema>;

export const CORRECTION_STATUSES = [
  "recommended",
  "choose",
  "waits_for_person",
  "accountant",
] as const;

export const CORRECTION_REASONS = [
  "potential_prior_period_error",
  "policy_names_no_treatment",
  "no_open_month",
  "later_fiscal_year",
  "several_ways",
  "month_soft_closed",
  "month_must_be_reopened",
  "own_month_takes_nothing",
  "own_month_takes_it",
  ...bookHoldSchema.options,
] as const;

export const correctionOutcomeSchema = z.object({
  status: z.enum(CORRECTION_STATUSES),
  because: z.enum(CORRECTION_REASONS),
  treatments: z.array(z.enum(CORRECTION_TREATMENTS)),
  recommended: z.enum(CORRECTION_TREATMENTS).nullable(),
  firstOpenMonth: z.string().nullable(),
  accountingEffectiveDate: z.string().nullable(),
});

export type CorrectionOutcome = z.infer<typeof correctionOutcomeSchema>;

export const CORRECTION_EXAMPLES = [
  "refund_now",
  "refund_soft_closed",
  "refund_hard_closed",
  "refund_before_opening",
  "late_gift",
  "possible_error_last_year",
] as const;

const correctionExampleSchema = z.object({
  example: z.enum(CORRECTION_EXAMPLES),
  happenedOn: z.string(),
  active: correctionOutcomeSchema.nullable(),
  proposed: correctionOutcomeSchema.nullable(),
});

export type CorrectionExample = z.infer<typeof correctionExampleSchema>;

const correctionRulesSchema = z.object({
  choices: correctionChoicesSchema,
  acceptance: z.string().min(1),
  contentSha256: z.string().length(64),
});

export type CorrectionRules = z.infer<typeof correctionRulesSchema>;

const correctionVersionSchema = correctionRulesSchema.extend({
  version: z.number().int().positive(),
  reason: z.string().nullable(),
  effectiveFrom: z.string(),
  confirmedByName: z.string().nullable(),
});

export type CorrectionVersion = z.infer<typeof correctionVersionSchema>;

export const correctionSetupSchema = z.object({
  legalEntityId: z.string(),
  version: z.number().int().nonnegative(),
  proposed: correctionRulesSchema.nullable(),
  versions: z.array(correctionVersionSchema),
  preview: z.array(correctionExampleSchema),
});

export type CorrectionSetup = z.infer<typeof correctionSetupSchema>;

export const correctionSetupAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), setup: correctionSetupSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type CorrectionSetupAnswer = z.infer<typeof correctionSetupAnswerSchema>;
