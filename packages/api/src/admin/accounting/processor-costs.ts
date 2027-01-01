import { z } from "zod";

import { refundDatesSchema } from "./corrections-answer";
import { transactionClassSchema } from "./payouts-answer";

export const COST_EVENTS = [
  "processor_cost",
  "processor_cost_returned",
] as const;

export type CostEvent = (typeof COST_EVENTS)[number];

export const COST_ROLES = ["processor_fee", "dispute_fee"] as const;

export type CostRole = (typeof COST_ROLES)[number];

const cents = z.number().int();

export const costOfEntrySchema = z.object({
  componentId: z.string(),
  class: transactionClassSchema,
  bookedBefore: cents,
  whole: cents,
});

export type CostOfEntry = z.infer<typeof costOfEntrySchema>;

export const releasedCostSchema = z.object({
  costId: z.string(),
  componentId: z.string(),
  event: z.enum(COST_EVENTS),
  class: transactionClassSchema,
  accountRole: z.enum(COST_ROLES),
  amount: cents.positive(),
  entryId: z.string(),
  dates: refundDatesSchema,
});

export type ReleasedCost = z.infer<typeof releasedCostSchema>;

const costTallySchema = z.object({
  costs: z.number().int().nonnegative(),
  amount: cents.nonnegative(),
});

export const costTotalsSchema = z.object({
  charged: costTallySchema,
  returned: costTallySchema,
});

export type CostTotals = z.infer<typeof costTotalsSchema>;
