import { z } from "zod";

export const ACCOUNTING_AUTHORITIES = [
  { authority: "source_records", status: "not_available" },
  { authority: "payment_processor", status: "not_available" },
  { authority: "bank", status: "not_set_up" },
  { authority: "asym_release", status: "not_available" },
  { authority: "books", status: "not_set_up" },
] as const;

const accountingAuthoritySchema = z.object({
  authority: z.enum([
    "source_records",
    "payment_processor",
    "bank",
    "asym_release",
    "books",
  ]),
  status: z.enum(["not_available", "not_set_up"]),
});

export type AccountingAuthority = z.infer<typeof accountingAuthoritySchema>;

export const accountingSourceSchema = z.object({
  source: z.enum([
    "posted_contributions",
    "credit_adjustments",
    "deposit_groups",
    "expense_handoffs",
  ]),
  status: z.enum([
    "ready",
    "partly_ready",
    "not_recorded",
    "disabled",
    "contract_unsupported",
    "entity_not_attributed",
    "evidence_stale",
  ]),
});

export type AccountingSource = z.infer<typeof accountingSourceSchema>;

const readyForAccountingSchema = z.object({
  view: z.literal("ready_for_accounting"),
  legalEntity: z.object({ id: z.string(), name: z.string() }),
  setup: z.object({
    status: z.enum(["not_started", "started"]),
    revision: z.number().int().nonnegative(),
    startedAt: z.string().nullable(),
  }),
  freshness: z.object({
    observedAt: z.string(),
    basis: z.literal("projection"),
  }),
  authorities: z.array(accountingAuthoritySchema),
  sources: z.array(accountingSourceSchema),
});

export type ReadyForAccounting = z.infer<typeof readyForAccountingSchema>;

export const accountingBlockSchema = z.enum([
  "legal_entity_missing",
  "multi_entity_not_ready",
]);

export type AccountingBlock = z.infer<typeof accountingBlockSchema>;

export const accountingDoorwayAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), doorway: readyForAccountingSchema }),
  z.object({ state: z.literal("blocked"), reason: accountingBlockSchema }),
]);

export type AccountingDoorwayAnswer = z.infer<
  typeof accountingDoorwayAnswerSchema
>;

export const accountingSetupStartedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  revision: z.number().int().positive(),
  startedAt: z.string(),
});

export type AccountingSetupStarted = z.infer<
  typeof accountingSetupStartedSchema
>;

export const POLICY_SOURCE = "posted_contributions";

export const POLICY_CONTRACT_VERSION = 1;

export const POLICY_ANSWERS = [
  "within_contribution_income",
  "separate_reduction_line",
] as const;

export const policyChoicesSchema = z.strictObject({
  refunds: z.enum(POLICY_ANSWERS),
  lostDisputes: z.enum(POLICY_ANSWERS),
});

export type PolicyChoices = z.infer<typeof policyChoicesSchema>;

export const POLICY_EVENTS = [
  "gift_posted",
  "refund",
  "refund_returned",
  "dispute_lost",
  "dispute_won_after_loss",
] as const;

export const POLICY_ACCOUNT_ROLES = [
  "processor_clearing",
  "contribution_income",
  "refund",
  "dispute",
] as const;

export const POLICY_NOT_COVERED = [
  "open_dispute",
  "gift_correction",
  "gift_void",
  "gift_write_off",
  "conditional_gift",
  "gift_held_as_agent",
  "gift_toward_missionary",
  "gift_in_kind",
  "gift_outside_online_processor",
  "gift_in_other_currency",
  "gift_dated_before_the_books",
  "gift_dated_in_a_closed_period",
  "exchange_payment",
  "processor_fee",
  "dispute_fee",
  "payout",
] as const;

export const policyEntrySchema = z.union([
  z.object({
    debit: z.enum(POLICY_ACCOUNT_ROLES),
    credit: z.enum([...POLICY_ACCOUNT_ROLES, "not_covered_yet"]),
  }),
  z.object({ undoes: z.enum(["refund", "dispute_lost"]) }),
]);

const policyRulesSchema = z.object({
  choices: policyChoicesSchema,
  events: z.array(
    z.object({ event: z.enum(POLICY_EVENTS), entry: policyEntrySchema }),
  ),
  notCovered: z.array(z.enum(POLICY_NOT_COVERED)),
  acceptance: z.string().min(1),
  contentSha256: z.string().length(64),
});

export type PolicyRules = z.infer<typeof policyRulesSchema>;

const policyVersionSchema = policyRulesSchema.extend({
  version: z.number().int().positive(),
  reason: z.string().nullable(),
  effectiveFrom: z.string(),
  confirmedByName: z.string().nullable(),
});

export type PolicyVersion = z.infer<typeof policyVersionSchema>;

export const postingSetupSchema = z.object({
  legalEntityId: z.string(),
  version: z.number().int().nonnegative(),
  proposed: policyRulesSchema,
  versions: z.array(policyVersionSchema),
});

export type PostingSetup = z.infer<typeof postingSetupSchema>;

export const POLICY_CHANGED =
  "The rules changed since you opened this page. Check them again before you confirm.";

export const policyBlockSchema = z.enum([
  ...accountingBlockSchema.options,
  "setup_not_started",
]);

export type PolicyBlock = z.infer<typeof policyBlockSchema>;

export const postingSetupAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), setup: postingSetupSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type PostingSetupAnswer = z.infer<typeof postingSetupAnswerSchema>;

export const policyRefusalSchema = z.enum([
  "source_family_unknown",
  "source_family_not_covered",
  "contract_unsupported",
  "choices_malformed",
  "choice_unknown",
  "choice_missing",
  "choice_answer_unknown",
  "acceptance_missing",
  "reason_missing",
  "reason_not_expected",
  "reason_too_long",
]);

export type PolicyRefusal = z.infer<typeof policyRefusalSchema>;

export const POLICY_REASON_LIMIT = 500;

export const policyConfirmedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  version: z.number().int().positive(),
  effectiveFrom: z.string(),
});

export type PolicyConfirmed = z.infer<typeof policyConfirmedSchema>;
