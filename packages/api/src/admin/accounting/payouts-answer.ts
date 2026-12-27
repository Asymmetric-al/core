import { z } from "zod";

import { accountingBlockSchema } from "./answer";

const PAYOUT_STATES = [
  "exact",
  "unknown_kind",
  "differs",
  "waiting",
  "not_read",
  "not_attributable",
  "gone",
] as const;

const PAYOUT_PROBLEMS = [
  "balance_type",
  "currency",
  "debit_differs",
  "debit_missing",
  "in_another_payout",
  "sum_differs",
] as const;

const UNATTRIBUTED_REASONS = [
  "amount_differs",
  "dispute_open",
  "dispute_won",
  "gift_not_posted",
  "identity_differs",
  "not_booked",
  "not_in_giving",
  "other_currency",
  "payment_failed",
  "repeated",
] as const;

const TRANSACTION_CLASSES = [
  "advance",
  "charge",
  "charge_failure",
  "conversion",
  "dispute",
  "dispute_reversal",
  "minimum_balance",
  "payout",
  "payout_reversal",
  "provider_fee",
  "refund",
  "refund_failure",
  "reserve",
  "tax",
  "topup",
  "topup_reversal",
] as const;

const READING_FAILURES = [
  "access_lost",
  "access_refused",
  "arithmetic",
  "key_refused",
  "malformed",
  "no_answer",
  "page_refused",
  "rate_limited",
  "read_failed",
] as const;

const cents = z.number().int();

const count = z.number().int().nonnegative();

const payoutSchema = z.object({
  payoutId: z.string(),
  amountMinor: cents,
  currency: z.string().regex(/^[a-z]{3}$/u),
  status: z.string(),
  failureCode: z.string().nullable(),
  isReversal: z.boolean(),
  wasReversed: z.boolean(),
  livemode: z.boolean(),
  createdAt: z.string(),
  arrivalDate: z.iso.date(),
  state: z.enum(PAYOUT_STATES),
  problems: z.array(z.enum(PAYOUT_PROBLEMS)),
  differenceMinor: cents.nullable(),
  transactionCount: count.nullable(),
  readAt: z.string().nullable(),
  unreadSince: z.string().nullable(),
  bankDifferenceMinor: cents.nullable(),
});

export type Payout = z.infer<typeof payoutSchema>;

const readingSchema = z.object({
  livemode: z.boolean(),
  lastCompleteAt: z.string().nullable(),
  completeUntil: z.string().nullable(),
  failure: z.enum(READING_FAILURES).nullable(),
});

export type PayoutReading = z.infer<typeof readingSchema>;

export const payoutsSchema = z.object({
  legalEntityId: z.string(),
  readings: z.array(readingSchema),
  payouts: z.array(payoutSchema),
  hasMore: z.boolean(),
});

export type Payouts = z.infer<typeof payoutsSchema>;

const transactionClassSchema = z.enum(TRANSACTION_CLASSES).nullable();

export type TransactionClass = z.infer<typeof transactionClassSchema>;

const reasonSchema = z.enum(UNATTRIBUTED_REASONS);

export type UnattributedReason = z.infer<typeof reasonSchema>;

const partSchema = z.object({
  fundId: z.string().nullable(),
  name: z.string().nullable(),
  amountMinor: cents,
});

const transactionSchema = z.object({
  transactionId: z.string(),
  createdAt: z.string(),
  class: transactionClassSchema,
  type: z.string(),
  reportingCategory: z.string(),
  currency: z.string(),
  amountMinor: cents,
  feeMinor: cents,
  contributionId: z.string().nullable(),
  reason: reasonSchema.nullable(),
  parts: z.array(partSchema),
});

export type PayoutTransaction = z.infer<typeof transactionSchema>;

const compositionSchema = z.object({
  funds: z.array(
    z.object({
      fundId: z.string().nullable(),
      name: z.string().nullable(),
      giftsMinor: cents,
      refundsMinor: cents,
      disputesMinor: cents,
      totalMinor: cents,
    }),
  ),
  unattributed: z.array(
    z.object({ reason: reasonSchema, count, amountMinor: cents }),
  ),
  transactionFeesMinor: cents,
  ownFeesMinor: cents,
  other: z.array(
    z.object({ class: transactionClassSchema, count, amountMinor: cents }),
  ),
  otherCurrencyCount: count,
  transactions: z.array(transactionSchema),
  nextAfter: z.string().nullable(),
});

export type PayoutComposition = z.infer<typeof compositionSchema>;

const bankLineSchema = z.object({
  observationId: z.string(),
  bankAccount: z.string(),
  bankDate: z.iso.date(),
  description: z.string().nullable(),
  amountMinor: cents,
  differenceMinor: cents,
});

export type PayoutBankLine = z.infer<typeof bankLineSchema>;

export const payoutDetailSchema = z.object({
  legalEntityId: z.string(),
  payout: payoutSchema,
  composition: compositionSchema.nullable(),
  bankAccountCount: count,
  bankLines: z.array(bankLineSchema),
});

export type PayoutDetail = z.infer<typeof payoutDetailSchema>;

const blockedSchema = z.object({
  state: z.literal("blocked"),
  reason: accountingBlockSchema,
});

export const payoutsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), payouts: payoutsSchema }),
  blockedSchema,
]);

export type PayoutsAnswer = z.infer<typeof payoutsAnswerSchema>;

export const payoutAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), detail: payoutDetailSchema }),
  z.object({ state: z.literal("changed") }),
  blockedSchema,
]);

export type PayoutAnswer = z.infer<typeof payoutAnswerSchema>;
