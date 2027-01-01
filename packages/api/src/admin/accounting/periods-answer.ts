import { z } from "zod";

import {
  BOOKS_HELD,
  BOOKS_REASON_LIMIT,
  BOOKS_STATES,
  bookHoldSchema,
  policyBlockSchema,
} from "./answer";
import { activityRegionSchema } from "./expense-answers";

export const PERIOD_STATES = ["open", "soft_closed", "hard_closed"] as const;

export type PeriodState = (typeof PERIOD_STATES)[number];

export const periodStateSchema = z.enum(PERIOD_STATES);

export const PERIOD_ACTIONS = [
  "soft_close",
  "reopen_to_soft_closed",
  "reopen_to_open",
] as const;

export type PeriodAction = (typeof PERIOD_ACTIONS)[number];

export const softCloseRefusalSchema = z.enum([
  "period_is_hard_closed",
  "period_is_soft_closed",
  "period_not_over",
  "earlier_period_open",
  "earlier_period_out_of_date",
]);

const periodChangeSchema = z.object({
  sequence: z.number().int().positive(),
  fromState: periodStateSchema,
  toState: periodStateSchema,
  reason: z.string(),
  changedAt: z.string(),
  changedByName: z.string().nullable(),
  commandId: z.string(),
});

export type PeriodChange = z.infer<typeof periodChangeSchema>;

const sharedCostSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  accountId: z.string(),
  accountNumber: z.string().nullable(),
  accountName: z.string().nullable(),
  activityRegion: activityRegionSchema,
  amountCents: z.number().int(),
});

export type SharedCost = z.infer<typeof sharedCostSchema>;

const periodSchema = z.object({
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  fiscalYearStart: z.iso.date(),
  numberInYear: z.number().int().min(1).max(12),
  state: periodStateSchema,
  outOfDate: z.boolean(),
  softCloseRefusal: softCloseRefusalSchema.nullable(),
  sharedCosts: z.array(sharedCostSchema),
  changes: z.array(periodChangeSchema),
});

export type Period = z.infer<typeof periodSchema>;

export const accountingPeriodsSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  today: z.iso.date(),
  revision: z.number().int().nonnegative(),
  twoPeople: z.boolean(),
  mayOpenFully: z.boolean(),
  periods: z.array(periodSchema),
});

export type AccountingPeriods = z.infer<typeof accountingPeriodsSchema>;

export const accountingPeriodsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), periods: accountingPeriodsSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type AccountingPeriodsAnswer = z.infer<
  typeof accountingPeriodsAnswerSchema
>;

export const periodRefusalSchema = z.enum([
  "books_not_started",
  ...bookHoldSchema.options,
  "reason_missing",
  "reason_too_long",
  "period_unknown",
  ...softCloseRefusalSchema.options,
  "period_is_open",
  "full_opening_not_allowed",
]);

export type PeriodRefusal = z.infer<typeof periodRefusalSchema>;

export const PERIOD_REFUSED: Record<PeriodRefusal, string> = {
  ...BOOKS_HELD,
  books_not_started: "Asym doesn’t keep the books of this legal entity.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
  period_unknown: "These books don’t have this month.",
  period_is_hard_closed: "This month is hard closed. Reopen it first.",
  period_is_soft_closed: "This month is already soft closed.",
  period_not_over: "You can close a month once it’s over.",
  earlier_period_open: "Close the months before it first.",
  earlier_period_out_of_date:
    "An earlier month was reopened. Close that one again first.",
  period_is_open: "This month is already open.",
  full_opening_not_allowed:
    "Only an administrator of this organization can open this month fully.",
};

export const PERIODS_CHANGED =
  "Somebody else closed or reopened a month first, so your request wasn’t used. Check what it says now.";

export const periodChangedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  periodStart: z.iso.date(),
  revision: z.number().int().positive(),
});

export type PeriodChanged = z.infer<typeof periodChangedSchema>;
