import { z } from "zod";

import { refundDatesSchema } from "./corrections-answer";
import { transactionClassSchema } from "./payouts-answer";

export const MONEY_EVENTS = [
  "money_settled",
  "money_taken_back",
  "money_returned",
] as const;

export type MoneyEvent = (typeof MONEY_EVENTS)[number];

export const MONEY_KINDS = [
  "excess",
  "refund",
  "loss",
  "unposted",
  "movement",
] as const;

export type MoneyKind = (typeof MONEY_KINDS)[number];

export const SETTLED_ROLES = [
  "expense",
  "other_asset",
  "other_income",
  "other_liability",
] as const;

export const MONEY_ROLES = [...SETTLED_ROLES, "bank"] as const;

export type MoneyRole = (typeof MONEY_ROLES)[number];

export const BOOKED_ALREADY = [
  "booked_by_hand",
  "booked_by_core",
  "more_than_moved",
] as const;

export type BookedAlready = (typeof BOOKED_ALREADY)[number];

export const bookedEntrySchema = z.object({
  entryId: z.string(),
  entryDate: z.iso.date(),
});

export type BookedEntry = z.infer<typeof bookedEntrySchema>;

const signedCents = z.number().int();

const moneyWords = {
  moneyId: z.string(),
  kind: z.enum(MONEY_KINDS),
  class: transactionClassSchema,
  amount: signedCents,
};

export const moneyOfEntrySchema = z.object({
  ...moneyWords,
  settledEntryId: z.string().nullable(),
  undoneEntryId: z.string().nullable(),
});

export type MoneyOfEntry = z.infer<typeof moneyOfEntrySchema>;

export const releasedMoneySchema = z.object({
  ...moneyWords,
  event: z.enum(MONEY_EVENTS),
  entryId: z.string(),
  settledEntryId: z.string().nullable(),
  dates: refundDatesSchema,
});

export type ReleasedMoney = z.infer<typeof releasedMoneySchema>;
