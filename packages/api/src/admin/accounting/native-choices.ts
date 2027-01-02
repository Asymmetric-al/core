import { z } from "zod";

import { activityRegionSchema, expenseFunctionSchema } from "./expense-answers";

const NOT_DECIDED = "not_decided";

export const CENTS_LIMIT = 99_999_999_999_999;

export const RATE_LIMIT = 9999;

const answered = <const Answers extends readonly [string, ...string[]]>(
  ...answers: Answers
) => z.enum([...answers, NOT_DECIDED]);

const wholeUpTo = (limit: number) => z.number().int().nonnegative().max(limit);

const choicesWithAnAnswer = z.strictObject({
  opening_restriction_evidence: answered("donor_terms", "accountant_schedule"),
  shared_cash: answered("by_fund_balance"),
  loans_between_funds: answered("each_authorized", "none_allowed"),
  donor_preference: answered("accepted_terms_decide"),
  earlier_expense: answered("can_release", "cannot_release"),
  gifts_held_as_agent: answered(
    "accepted_terms_decide",
    "finance_decides_each",
  ),
  support_deficits_and_refunds: answered(
    "general_fund_bears",
    "finance_decides_each",
  ),
  promise_discount_rate: z.union([
    z.literal(NOT_DECIDED),
    wholeUpTo(RATE_LIMIT),
  ]),
  wire_fee: answered("bank_expense", "part_of_the_grant"),
  partial_return: answered("reduces_the_grant", "finance_decides_each"),
  control_over_foreign_grants: answered("approved_before_sending"),
  operations_in_usd: answered("confirmed"),
  field_and_partner_advances: answered("asset_until_reported"),
  foreign_items: answered("held_until_known_in_usd"),
  foreign_activity_location: answered(
    "where_the_work_was_done",
    "where_the_money_was_sent",
  ),
  cash_definition: answered("accepted", "not_accepted"),
  liquidity_order: answered("nearness_to_cash", "current_and_noncurrent"),
  part_year_statements: answered("issued_for_the_part_year", "not_issued"),
  year_end_exception: z.union([z.literal("none"), wholeUpTo(CENTS_LIMIT)]),
  uncorrected_differences_referral: z.union([
    z.literal(NOT_DECIDED),
    wholeUpTo(CENTS_LIMIT),
  ]),
});

export const costRuleSchema = z.strictObject({
  fund_id: z.guid(),
  expense_function: expenseFunctionSchema.exclude(["shared_cost_pool"]),
  activity_region: activityRegionSchema,
});

export type CostRule = z.infer<typeof costRuleSchema>;

const formerFeeAnswerSchema = answered("fund_of_the_gift", "general_fund");

export type FormerFeeAnswer = z.infer<typeof formerFeeAnswerSchema>;

export const nativeChoicesSchema = choicesWithAnAnswer.extend({
  processor_fee_fund: formerFeeAnswerSchema.optional(),
  processor_costs: costRuleSchema.optional(),
});

export type NativeChoices = z.infer<typeof nativeChoicesSchema>;

export const nativeChoiceSchema = choicesWithAnAnswer.keyof();

export type NativeChoice = z.infer<typeof nativeChoiceSchema>;

export const ACCOUNT_ROLES = [
  "bank",
  "undeposited_funds",
  "processor_clearing",
  "payout_in_transit",
  "processor_dispute_receivable",
  "promise_receivable",
  "due_from_other_funds",
  "other_asset",
  "property_and_equipment",
  "accumulated_depreciation",
  "payable",
  "accrued_expense",
  "organization_card",
  "conditional_gift_liability",
  "agent_gift_liability",
  "due_to_other_funds",
  "other_liability",
  "net_assets_without_donor_restrictions",
  "net_assets_with_donor_restrictions",
  "contribution_income",
  "refund",
  "dispute",
  "gift_in_kind_income",
  "other_income",
  "release_from_restriction",
  "expense",
  "processor_fee",
  "dispute_fee",
  "fund_transfer",
] as const;

export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const CHART_LIMIT = 500;

export const chartEntrySchema = z.strictObject({
  accountRole: z.enum(ACCOUNT_ROLES),
  number: z.string().max(100),
  name: z.string().max(1000),
});

export type ChartEntry = z.infer<typeof chartEntrySchema>;
