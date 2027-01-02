import { z } from "zod";

import { refundDatesSchema } from "./corrections-answer";

export const PAYOUT_EVENTS = [
  "payout_left",
  "payout_arrived",
  "payout_returned",
] as const;

export type PayoutEvent = (typeof PAYOUT_EVENTS)[number];

export const PAYOUT_ROLES = ["payout_in_transit", "bank"] as const;

const cents = z.number().int();

export const payoutOfEntrySchema = z.object({
  payoutId: z.string(),
  amount: cents,
  leftEntryId: z.string().nullable(),
});

export type PayoutOfEntry = z.infer<typeof payoutOfEntrySchema>;

export const releasedPayoutSchema = z.object({
  factId: z.string(),
  payoutId: z.string(),
  event: z.enum(PAYOUT_EVENTS),
  amount: cents,
  entryId: z.string(),
  dates: refundDatesSchema,
});

export type ReleasedPayout = z.infer<typeof releasedPayoutSchema>;

const payoutTallySchema = z.object({
  payouts: z.number().int().nonnegative(),
  amount: cents,
});

export const payoutTotalsSchema = z.object({
  left: payoutTallySchema,
  arrived: payoutTallySchema,
  returned: payoutTallySchema,
});

export type PayoutTotals = z.infer<typeof payoutTotalsSchema>;
