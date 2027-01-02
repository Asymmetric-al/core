import { z } from "zod";

import {
  LATE_MONTHS,
  monthDecisionSchema,
  monthTreatmentSchema,
} from "./evidence-review-answer";
import { policyBlockSchema } from "./answer";
import { activityRegionSchema, expenseFunctionSchema } from "./expense-answers";
import { transactionClassSchema } from "./payouts-answer";
import { reconciliationBlockSchema } from "./reconciliation-answer";
import {
  RELEASE_BLOCKED,
  RELEASE_REFUSED,
  recordedLineSchema,
  releaseHeldSchema,
} from "./releases-answer";
import {
  BOOKED_ALREADY,
  MONEY_EVENTS,
  MONEY_KINDS,
  MONEY_ROLES,
  bookedEntrySchema,
} from "./settle-money-facts";

import type { JsonObject } from "@asym/database/types";
import type { ReleaseBlock } from "./releases-answer";

const cents = z.number().int();

const moved = cents.refine((amount) => amount !== 0);

const count = z.number().int().nonnegative();

const listed = <Row extends z.ZodType>(row: Row) =>
  z
    .object({ count, rows: z.array(row) })
    .refine((list) => list.count >= list.rows.length);

const WAITS_FOR = [
  "decide_the_other_first",
  ...BOOKED_ALREADY,
  "release_first",
  "second_person_needed",
] as const;

const moneyOfFundSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  amount: cents,
});

export type MoneyOfFund = z.infer<typeof moneyOfFundSchema>;

const moneyToDecideSchema = z.object({
  moneyId: z.string(),
  kind: z.enum(MONEY_KINDS),
  amount: moved,
  class: transactionClassSchema,
  category: z.string().nullable(),
  contributionId: z.string().nullable(),
  happenedOn: z.iso.date(),
  recordedOn: z.iso.date(),
  roles: z.array(z.enum(MONEY_ROLES)),
  funds: z.array(moneyOfFundSchema).min(1).nullable(),
  fundIsFixed: z.boolean(),
  confirm: z.boolean(),
  reason: z.enum(WAITS_FOR).nullable(),
  inTheWay: bookedEntrySchema.nullable(),
  belongsTo: bookedEntrySchema.extend({ amount: moved }).nullable(),
});

export type MoneyToDecide = z.infer<typeof moneyToDecideSchema>;

const openDisputeSchema = z.object({
  giftDisputeId: z.string(),
  contributionId: z.string().nullable(),
  openedOn: z.iso.date(),
  funds: z.array(moneyOfFundSchema),
  aboveTheGift: cents.nonnegative(),
});

export type OpenDispute = z.infer<typeof openDisputeSchema>;

const SETTLED_STATES = [
  "stands",
  "gift_found",
  "cost_found",
  "changed",
  "returned",
  "taken_back",
  "came_back",
  "answers",
] as const;

export type SettledState = (typeof SETTLED_STATES)[number];

const settledMoneySchema = z.object({
  moneyId: z.string(),
  event: z.enum(MONEY_EVENTS),
  kind: z.enum(MONEY_KINDS),
  amount: moved,
  class: transactionClassSchema,
  contributionId: z.string().nullable(),
  happenedOn: z.iso.date(),
  entryId: z.string(),
  entryDate: z.iso.date(),
  reason: z.string(),
  account: z
    .object({
      accountRole: z.string(),
      number: z.string(),
      name: z.string(),
    })
    .nullable(),
  state: z.enum(SETTLED_STATES),
});

export type SettledMoney = z.infer<typeof settledMoneySchema>;

export const HELD_BACK_CLASSES = ["reserve", "minimum_balance"] as const;

export const moneyToSettleSchema = z.object({
  legalEntityId: z.string(),
  canSettle: z.boolean(),
  decide: listed(moneyToDecideSchema).and(z.object({ waiting: count })),
  open: listed(openDisputeSchema),
  settled: listed(settledMoneySchema).and(z.object({ toTakeBack: count })),
  heldBack: z.array(
    z.object({ class: z.enum(HELD_BACK_CLASSES), amount: moved }),
  ),
});

export type MoneyToSettle = z.infer<typeof moneyToSettleSchema>;

export const moneyToSettleAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: moneyToSettleSchema }),
  z.object({ state: z.literal("blocked"), reason: reconciliationBlockSchema }),
]);

export type MoneyToSettleAnswer = z.infer<typeof moneyToSettleAnswerSchema>;

const namedSchema = z.strictObject({
  moneyId: z.guid(),
  treatment: monthTreatmentSchema,
});

export const askedMoneySchema = z.union([
  namedSchema.extend({
    role: z.enum(MONEY_ROLES),
    accountId: z.guid(),
    fundId: z.guid().nullable(),
    expenseFunction: expenseFunctionSchema.nullable(),
    activityRegion: activityRegionSchema.nullable(),
  }),
  namedSchema.extend({ takeBack: z.literal(true) }),
  namedSchema.extend({ confirm: z.literal(true) }),
]);

export type AskedMoney = z.infer<typeof askedMoneySchema>;

export function moneyArgument(asked: AskedMoney): JsonObject {
  const named = { money_id: asked.moneyId, treatment: asked.treatment };

  if ("takeBack" in asked) {
    return { ...named, take_back: true };
  }

  return "confirm" in asked
    ? { ...named, confirm: true }
    : {
        ...named,
        role: asked.role,
        account_id: asked.accountId,
        fund_id: asked.fundId,
        expense_function: asked.expenseFunction,
        activity_region: asked.activityRegion,
      };
}

const LATE_MONEY = [...LATE_MONTHS, "money_date_not_usable"] as const;

export type LateMoney = (typeof LATE_MONEY)[number];

export const MONEY_REFUSALS = [
  "dispute_still_open",
  "core_books_it",
  "release_first",
  "opening_restriction_unknown",
  "money_came_back",
  "decide_the_other_first",
  ...BOOKED_ALREADY,
  "comes_with_the_step",
  "choice_needed",
  "account_not_allowed",
  "account_needed",
  "account_unknown",
  "account_retired",
  "expense_function_needed",
  "activity_region_needed",
  "expense_answers_not_taken",
  "fund_is_fixed",
  "fund_needed",
  "fund_unknown",
  "fund_not_in_the_opening",
  "bank_balance_reconciled",
  "second_person_needed",
  ...LATE_MONEY,
] as const;

const refusalSchema = z.object({
  reason: z.enum(MONEY_REFUSALS),
  fundId: z.string().nullable(),
  until: z.iso.date().nullable(),
  inTheWay: bookedEntrySchema.nullable(),
});

export type MoneyRefusal = z.infer<typeof refusalSchema>;

export const moneyPreviewSchema = z.object({
  legalEntityId: z.string(),
  refusals: z.array(refusalSchema),
  blocks: z.array(releaseHeldSchema),
  money: z.object({
    moneyId: z.string(),
    event: z.enum(MONEY_EVENTS),
    kind: z.enum(MONEY_KINDS),
    amount: moved,
    class: transactionClassSchema,
    happenedOn: z.iso.date(),
    accountingDate: z.iso.date().nullable(),
    payoutCounted: z.boolean(),
  }),
  recorded: z.array(recordedLineSchema),
  decision: monthDecisionSchema(z.enum(LATE_MONEY)),
  previewSha256: z.string().length(64).nullable(),
});

export type MoneyPreview = z.infer<typeof moneyPreviewSchema>;

export const moneyPreviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), preview: moneyPreviewSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type MoneyPreviewAnswer = z.infer<typeof moneyPreviewAnswerSchema>;

const NEWEST_RULES =
  "Your rules are older than this. Confirm the newest ones first, under “How your books record gifts”.";

export const MONEY_BLOCKED: Record<ReleaseBlock, string> = {
  ...RELEASE_BLOCKED,
  setup_not_started: "Start accounting setup first.",
  event_not_covered: NEWEST_RULES,
  event_excluded:
    "Your rules keep refunds out of these books. Confirm others first, under “How your books record gifts”.",
  event_unknown: NEWEST_RULES,
  event_date_not_covered: NEWEST_RULES,
};

export const MONEY_NOT_POSTED = {
  reason_missing: RELEASE_REFUSED.reason_missing,
  reason_too_long: RELEASE_REFUSED.reason_too_long,
  money_refused:
    "This can’t be posted any more, so nothing was posted. Check it again to see why.",
};

export type MoneyNotPosted = keyof typeof MONEY_NOT_POSTED;

export const MONEY_CHANGED =
  "Something changed since you looked, so nothing was posted. Look at the money again.";
