import { z } from "zod";

import { refundDatesSchema } from "./corrections-answer";

export const PAYOUT_EVENTS = [
  "payout_left",
  "payout_arrived",
  "payout_returned",
] as const;

export type PayoutEvent = (typeof PAYOUT_EVENTS)[number];

export const BOOKED_PAYOUT_EVENTS = [
  ...PAYOUT_EVENTS,
  "payout_taken_back",
] as const;

export type BookedPayoutEvent = (typeof BOOKED_PAYOUT_EVENTS)[number];

export const BY_HAND_CAUSES = [
  "movements_waiting",
  "payout_differs",
  "payout_unknown_kind",
  "balance_differs",
  "later_payout_booked",
  "opening_holds_less",
  "amount_differs",
  "payout_crosses_the_opening",
] as const;

export type ByHandCause = (typeof BY_HAND_CAUSES)[number];

export const TAKE_BACK_PROBLEMS = [
  "later_step_booked",
  "payout_counted",
] as const;

export type TakeBackProblem = (typeof TAKE_BACK_PROBLEMS)[number];

export const PAYOUT_ROLES = ["payout_in_transit", "bank"] as const;

const cents = z.number().int();

export const payoutOfEntrySchema = z.object({
  payoutId: z.string(),
  amount: cents,
  leftEntryId: z.string().nullable(),
  byHand: z.boolean(),
  because: z.enum(BY_HAND_CAUSES).nullable(),
  undoesEntryId: z.string().nullable(),
  takenBackEntryId: z.string().nullable(),
  takeBack: z.string().nullable(),
  takeBackProblem: z.enum(TAKE_BACK_PROBLEMS).nullable(),
});

export type PayoutOfEntry = z.infer<typeof payoutOfEntrySchema>;

export const releasedPayoutSchema = z.object({
  factId: z.string(),
  payoutId: z.string(),
  event: z.enum(BOOKED_PAYOUT_EVENTS),
  amount: cents,
  byHand: z.boolean(),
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
  takenBack: payoutTallySchema,
});

export type PayoutTotals = z.infer<typeof payoutTotalsSchema>;

export const payoutInBooksSchema = z.object({
  opening: z
    .enum(["bank", "processor_clearing", "payout_in_transit"])
    .nullable(),
  steps: z.array(
    z.object({
      event: z.enum(PAYOUT_EVENTS),
      entryId: z.string(),
      entryDate: z.iso.date(),
      byHand: z.boolean(),
    }),
  ),
});

export type PayoutInBooks = z.infer<typeof payoutInBooksSchema>;
