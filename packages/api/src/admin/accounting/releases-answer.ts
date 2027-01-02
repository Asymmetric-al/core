import { z } from "zod";

import {
  BOOKS_HELD,
  BOOKS_REASON_LIMIT,
  POLICY_BLOCKED,
  bookHoldSchema,
  policyBlockSchema,
} from "./answer";
import {
  DISPUTE_EVENTS,
  REFUND_EVENTS,
  disputeStepSchema,
  refundDatesSchema,
} from "./corrections-answer";
import { PERIOD_STATES } from "./periods-answer";
import {
  COST_ROLES,
  costTotalsSchema,
  releasedCostSchema,
} from "./processor-costs";
import {
  PAYOUT_ROLES,
  payoutTotalsSchema,
  releasedPayoutSchema,
} from "./processor-payouts";
import {
  BOOKED_ALREADY,
  SETTLED_ROLES,
  bookedEntrySchema,
  releasedMoneySchema,
} from "./settle-money-facts";

export const GIFT_STATES = [
  "in",
  "waits",
  "held",
  "excluded",
  "released",
] as const;

export type GiftState = (typeof GIFT_STATES)[number];

export const LEFT_OUT_REASONS = [
  "gift_recorded_outside_asym",
  "test_payment",
  "gift_void",
  "gift_write_off",
  "gift_correction",
  "gift_in_kind",
  "exchange_payment",
  "gift_toward_missionary",
  "gift_outside_online_processor",
  "gift_in_other_currency",
  "contribution_not_confirmed",
  "gift_date_basis_not_recorded",
  "gift_with_undecided_terms",
  "conditional_gift",
  "gift_held_as_agent",
  "agent_choice_not_decided",
  "preference_choice_not_decided",
  "gift_dated_before_the_books",
  "gift_dated_in_a_closed_period",
  "books_or_owner_not_recorded",
  "posted_by_another_owner",
  "gift_in_another_period",
  "fund_not_settled",
  ...BOOKED_ALREADY,
] as const;

export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];

export const RELEASE_ROLES = [
  "processor_clearing",
  "contribution_income",
  "conditional_gift_liability",
  "agent_gift_liability",
  "refund",
  "promise_receivable",
  "processor_dispute_receivable",
  "dispute",
  ...COST_ROLES,
  ...PAYOUT_ROLES,
  ...SETTLED_ROLES,
] as const;

export type ReleaseRole = (typeof RELEASE_ROLES)[number];

const releaseHoldSchema = z.enum([
  "source_family_unknown",
  "occurrence_unknown",
  "occurrence_not_offered",
  "not_recorded",
  "disabled",
  "contract_unsupported",
  "entity_not_attributed",
  "evidence_stale",
  "books_not_native",
  ...bookHoldSchema.options,
  "before_opening",
  "period_hard_closed",
  "period_soft_closed",
  "release_waits",
  "source_family_not_covered",
  "not_confirmed",
  "policy_not_confirmed",
  "event_not_covered",
  "event_excluded",
  "event_unknown",
  "event_date_not_covered",
  "rules_unsupported",
  "cost_fund_missing",
  "cost_fund_not_usable",
  "payout_rules_not_confirmed",
  "mapping_missing",
  "policy_choice_not_decided",
  "activity_rule_not_decided",
  "account_needed",
  "account_unknown",
  "account_retired",
]);

export type ReleaseHold = z.infer<typeof releaseHoldSchema>;

export const releaseBlockSchema = z.enum([
  ...policyBlockSchema.options,
  ...releaseHoldSchema.options,
]);

export type ReleaseBlock = z.infer<typeof releaseBlockSchema>;

const NOT_CONNECTED =
  "Asym hasn’t finished connecting your gifts to accounting. There’s nothing for your team to do.";

const RULES_NOT_READY =
  "Confirm the rules for your books first, under “How your books record gifts”.";

export const RELEASE_BLOCKED: Record<ReleaseBlock, string> = {
  ...POLICY_BLOCKED,
  setup_not_started: "Start accounting setup before you release gifts.",
  source_family_unknown: NOT_CONNECTED,
  occurrence_unknown: NOT_CONNECTED,
  occurrence_not_offered: NOT_CONNECTED,
  not_recorded:
    "Asym checks new organizations within a few hours. There’s nothing for your team to do. Contact Asym if you still see this tomorrow.",
  disabled:
    "Asym stopped releases here because of how your gifts are recorded, so that your books stay right. Asym has to put it right. Your gifts and receipts go on as usual. Contact Asym if you still see this tomorrow.",
  contract_unsupported: NOT_CONNECTED,
  entity_not_attributed:
    "Your gifts don’t name your legal entity yet. Asym has to add it.",
  evidence_stale:
    "Asym’s check of your gifts is out of date. Asym runs it again by itself. Contact Asym if you still see this tomorrow.",
  ...BOOKS_HELD,
  books_not_native: "Asym doesn’t keep the books of this legal entity.",
  before_opening: "This month is before your books opened.",
  period_hard_closed:
    "This month is hard closed, so nothing more goes into it. Finance staff and administrators can reopen it under “Periods”.",
  period_soft_closed: "This month is soft closed.",
  release_waits:
    "This month is soft closed. Reopen it under “Periods”, or ask someone who may post to closed months to release it.",
  source_family_not_covered: RULES_NOT_READY,
  not_confirmed: RULES_NOT_READY,
  policy_not_confirmed: RULES_NOT_READY,
  event_not_covered: "Your rules don’t cover new gifts yet.",
  event_excluded: "Your rules keep gifts out of these books.",
  event_unknown: "Your rules don’t cover new gifts yet.",
  event_date_not_covered:
    "Your rules don’t say yet which date a gift gets in the books.",
  rules_unsupported:
    "Asym can’t use this version of your rules yet. Asym has to update it.",
  cost_fund_missing:
    "Say first which fund pays what your payment processor charges, under “How your books record gifts”.",
  cost_fund_not_usable:
    "The fund that pays what your payment processor charges can’t do that any more: it’s closed, it has a donor purpose, or it’s for a missionary, a project or a campaign. Choose another one under “How your books record gifts”.",
  payout_rules_not_confirmed:
    "Your rules are older than payouts. Confirm the newest ones first, under “How your books record gifts”.",
  mapping_missing:
    "Confirm which fund each missionary’s gifts go to first, under “Funds for your missionaries”. You can do that with none assigned yet.",
  policy_choice_not_decided:
    "Decide first, in your rules, whether every operation works in U.S. dollars only.",
  activity_rule_not_decided:
    "Decide first, in your rules, which place counts for activity abroad.",
  account_needed:
    "Asym can’t tell which of your accounts this goes to. Asym has to add a way to choose one. There’s nothing for your team to do.",
  account_unknown:
    "Your books have no account for this. Add one under “Chart of accounts”.",
  account_retired:
    "The account for this was retired. Add a new one under “Chart of accounts”.",
};

const HOLD_CAUSES = [
  "source",
  "period",
  "policy",
  "mapping",
  "policy_choice",
  "account",
] as const;

export const releaseHeldSchema = z.object({
  cause: z.enum(HOLD_CAUSES),
  reason: releaseHoldSchema,
  accountRole: z.enum(RELEASE_ROLES).nullable(),
});

export type ReleaseHeld = z.infer<typeof releaseHeldSchema>;

const cents = z.number().int();

const reviewedGiftSchema = z.object({
  postedGiftId: z.string(),
  contributionId: z.string().nullable(),
  state: z.enum(GIFT_STATES),
  reason: z.enum(LEFT_OUT_REASONS).nullable(),
  inTheWay: bookedEntrySchema.nullable().default(null),
  date: z.iso.date().nullable(),
  amount: cents,
  currency: z.string(),
  returned: cents,
});

export type ReviewedGift = z.infer<typeof reviewedGiftSchema>;

export const recordedLineSchema = z.object({
  side: z.enum(["debit", "credit"]),
  accountRole: z.enum(RELEASE_ROLES),
  account: z
    .object({
      accountId: z.string(),
      number: z.string(),
      name: z.string(),
    })
    .nullable(),
  fundId: z.string(),
  fundName: z.string().nullable(),
  donorRestriction: z
    .enum([
      "with_donor_restrictions",
      "without_donor_restrictions",
      "not_applicable",
    ])
    .nullable(),
  purpose: z.enum(["gift", "fee_cover"]).nullable(),
  amount: cents,
  gifts: z.array(z.string()),
});

export type RecordedLine = z.infer<typeof recordedLineSchema>;

const tallySchema = z.object({
  gifts: z.number().int().nonnegative(),
  amount: cents,
});

export type Tally = z.infer<typeof tallySchema>;

const reviewMonthSchema = z.object({
  periodStart: z.iso.date(),
  state: z.enum(PERIOD_STATES),
  posted: z.number().int().nonnegative(),
  released: z.number().int().nonnegative(),
});

export type ReviewMonth = z.infer<typeof reviewMonthSchema>;

export const releaseReviewSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  limit: z.number().int().positive(),
  lineLimit: z.number().int().positive(),
  stoppedBy: z.enum(["gifts", "lines"]).nullable(),
  mayRelease: z.boolean(),
  months: z.array(reviewMonthSchema),
  beforeOpening: z.number().int().nonnegative(),
  periodStart: z.iso.date(),
  periodState: z.enum(PERIOD_STATES),
  source: z.object({
    status: z.string(),
    provedAt: z.string().nullable(),
    validUntil: z.string().nullable(),
  }),
  policyVersion: z.number().int().positive().nullable(),
  mappingVersion: z.number().int().positive().nullable(),
  mappingPolicyVersion: z.number().int().positive().nullable(),
  totals: z.array(
    z.object({
      currency: z.string(),
      posted: tallySchema,
      released: tallySchema,
      included: tallySchema,
      leftOut: tallySchema,
      elsewhere: tallySchema,
    }),
  ),
  blocks: z.array(releaseHeldSchema),
  gifts: z.array(reviewedGiftSchema),
  recorded: z.array(recordedLineSchema),
  reviewSha256: z.string().length(64).nullable(),
  nextAfter: z.string().nullable(),
});

export type ReleaseReview = z.infer<typeof releaseReviewSchema>;

export const releaseReviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), review: releaseReviewSchema }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("nothing_posted"), openingDate: z.iso.date() }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type ReleaseReviewAnswer = z.infer<typeof releaseReviewAnswerSchema>;

const refundTallySchema = z.object({
  refunds: z.number().int().nonnegative(),
  amount: cents.nonnegative(),
});

export const refundTotalsSchema = z.object({
  refunded: refundTallySchema,
  returned: refundTallySchema,
  disputes: z.array(
    z.object({
      event: z.enum(DISPUTE_EVENTS),
      steps: z.number().int().positive(),
      amount: cents.nonnegative(),
    }),
  ),
});

export type RefundTotals = z.infer<typeof refundTotalsSchema>;

const releaseSummarySchema = z.object({
  id: z.string(),
  sequence: z.number().int().positive(),
  holds: z.enum(["gifts", "refunds", "costs", "payouts", "money"]),
  periodStart: z.iso.date(),
  currency: z.string(),
  giftCount: z.number().int().positive(),
  amount: cents,
  refundTotals: refundTotalsSchema.nullable(),
  costTotals: costTotalsSchema.nullable(),
  payoutTotals: payoutTotalsSchema.nullable(),
  reason: z.string(),
  releasedAt: z.string(),
  releasedByName: z.string().nullable(),
  reviewSha256: z.string().length(64),
});

export type ReleaseSummary = z.infer<typeof releaseSummarySchema>;

export const releaseListSchema = z.object({
  legalEntityId: z.string(),
  releases: z.array(releaseSummarySchema),
  nextBefore: z.number().int().positive().nullable(),
});

export type ReleaseList = z.infer<typeof releaseListSchema>;

const afterGiftReleases = {
  holds: true,
  refundTotals: true,
  costTotals: true,
  payoutTotals: true,
} as const;

const onlyGifts = {
  holds: "gifts" as const,
  refundTotals: null,
  costTotals: null,
  payoutTotals: null,
};

const earlierSummary = z
  .strictObject(releaseSummarySchema.omit(afterGiftReleases).shape)
  .transform((summary) => ({ ...summary, ...onlyGifts }));

export const releaseListAnswerSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("found"),
    list: releaseListSchema.extend({
      releases: z.array(releaseSummarySchema.or(earlierSummary)),
    }),
  }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type ReleaseListAnswer = z.infer<typeof releaseListAnswerSchema>;

const releasedRefundSchema = z.object({
  refundId: z.string(),
  event: z.enum(REFUND_EVENTS),
  postedGiftId: z.string(),
  contributionId: z.string().nullable(),
  giftDate: z.iso.date(),
  amount: cents,
  entryId: z.string(),
  giftEntryId: z.string().nullable(),
  dates: refundDatesSchema,
  dispute: disputeStepSchema.nullable(),
});

export type ReleasedRefund = z.infer<typeof releasedRefundSchema>;

export const shortfallSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  amount: cents.positive(),
});

export type Shortfall = z.infer<typeof shortfallSchema>;

const releaseDetail = releaseSummarySchema.extend({
  legalEntityId: z.string(),
  policyVersion: z.number().int().positive(),
  mappingVersion: z.number().int().positive().nullable(),
  evidenceSha256: z.string().length(64),
  gifts: z.array(
    z.object({
      postedGiftId: z.string(),
      contributionId: z.string().nullable(),
      entryId: z.string(),
      date: z.iso.date(),
      amount: cents,
      returned: cents,
    }),
  ),
  refunds: z.array(releasedRefundSchema),
  costs: z.array(releasedCostSchema),
  payouts: z.array(releasedPayoutSchema),
  money: z.array(releasedMoneySchema).default([]),
  shortfalls: z.array(shortfallSchema),
  recorded: z.array(recordedLineSchema),
});

export const releaseDetailSchema = releaseDetail.refine(
  ({ holds, money }) => holds !== "money" || money.length > 0,
);

export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;

const earlierRelease = z
  .strictObject({
    ...releaseDetail.omit({
      ...afterGiftReleases,
      refunds: true,
      costs: true,
      payouts: true,
      money: true,
      shortfalls: true,
    }).shape,
    mappingVersion: z.number().int().positive(),
  })
  .transform((detail) => ({
    ...detail,
    ...onlyGifts,
    refunds: [],
    costs: [],
    payouts: [],
    money: [],
    shortfalls: [],
  }));

export const releaseDetailAnswerSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("found"),
    release: releaseDetailSchema.or(earlierRelease),
  }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type ReleaseDetailAnswer = z.infer<typeof releaseDetailAnswerSchema>;

export const releaseRefusalSchema = z.enum([
  "reason_missing",
  "reason_too_long",
  "too_many_gifts",
  "too_many_refunds",
  "too_many_costs",
  "too_many_payouts",
  "several_months",
]);

export type ReleaseRefusal = z.infer<typeof releaseRefusalSchema>;

export const RELEASE_REFUSED: Record<ReleaseRefusal, string> = {
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
  too_many_gifts:
    "This is more than one release takes. Release fewer gifts at once.",
  too_many_refunds:
    "This is more than one release takes. Release fewer refunds at once.",
  too_many_costs:
    "This is more than one release takes. Release fewer fees at once.",
  too_many_payouts:
    "This is more than one release takes. Release fewer payouts at once.",
  several_months: "One release goes into one month.",
};

export const RELEASE_CHANGED =
  "Something changed since you looked, so nothing was released or posted. Check what it says now.";

export const releaseCreatedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  releaseId: z.string(),
  sequence: z.number().int().positive(),
});

export type ReleaseCreated = z.infer<typeof releaseCreatedSchema>;
