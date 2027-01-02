import { z } from "zod";

import { accountingBlockSchema } from "./answer";
import { payoutInBooksSchema } from "./processor-payouts";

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

export const transactionClassSchema = z.enum(TRANSACTION_CLASSES).nullable();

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
  amountMinor: cents,
  differenceMinor: cents,
});

export type PayoutBankLine = z.infer<typeof bankLineSchema>;

const costEvidenceSchema = z.object({
  costCount: count,
  missing: count,
  differs: count,
  unclassified: count,
  totalMinor: cents.nullable(),
});

const providerLabel = z.string().regex(/^[a-z][a-z0-9_]{0,99}$/u);

const balanceGroup = z.object({
  class: transactionClassSchema,
  count: count.positive(),
  amountMinor: cents,
  feeMinor: cents,
  netMinor: cents,
  example: z
    .object({ type: providerLabel, reportingCategory: providerLabel })
    .optional(),
});

const balanceWindowSchema = z.object({
  mode: z.literal("balance_window"),
  currency: payoutSchema.shape.currency,
  balanceType: providerLabel,
  fromAt: z.iso.datetime({ offset: true, precision: 0 }),
  untilAt: z.iso.datetime({ offset: true, precision: 0 }),
  readAt: z.iso.datetime({ offset: true }),
  pages: count.positive(),
  movementCount: count.positive(),
  amountMinor: cents,
  feeMinor: cents,
  netMinor: cents,
  unclassified: count,
  classifications: z
    .array(balanceGroup)
    .min(1)
    .max(TRANSACTION_CLASSES.length + 1),
});

export type PayoutBalanceWindow = z.infer<typeof balanceWindowSchema>;

function validGroups(activity: PayoutBalanceWindow) {
  const classes = new Set<TransactionClass>();
  let total = 0;
  let unknown = 0;
  let amount = 0n;
  let fee = 0n;

  for (const group of activity.classifications) {
    if (
      classes.has(group.class) ||
      (group.class === null) !== Boolean(group.example) ||
      group.amountMinor - group.feeMinor !== group.netMinor
    ) {
      return false;
    }

    if (group.class === null) {
      unknown = group.count;
    }

    classes.add(group.class);
    total += group.count;
    amount += BigInt(group.amountMinor);
    fee += BigInt(group.feeMinor);
  }

  return (
    classes.has("payout") &&
    unknown === activity.unclassified &&
    total === activity.movementCount &&
    amount === BigInt(activity.amountMinor) &&
    fee === BigInt(activity.feeMinor) &&
    amount - fee === BigInt(activity.netMinor)
  );
}

const payoutDetail = z.object({
  legalEntityId: z.string(),
  payout: payoutSchema,
  composition: compositionSchema.nullable(),
  costEvidence: costEvidenceSchema.nullish(),
  balanceWindow: balanceWindowSchema.nullish(),
  inBooks: payoutInBooksSchema.nullish(),
  bankAccountCount: count,
  bankLines: z.array(bankLineSchema),
});

export type PayoutDetail = z.infer<typeof payoutDetail>;

function validCostEvidence({
  payout,
  composition,
  costEvidence,
}: PayoutDetail) {
  if (!costEvidence) {
    return true;
  }

  const { transactionCount } = payout;

  if (payout.state !== "exact" || transactionCount === null || !composition) {
    return false;
  }

  const { costCount, missing, differs, unclassified, totalMinor } =
    costEvidence;

  const unresolved = missing + differs + unclassified;
  const recordsIncludingTransfer = transactionCount + 1;

  if (
    costCount > transactionCount ||
    costCount + unresolved > recordsIncludingTransfer
  ) {
    return false;
  }

  if (unresolved > 0) {
    return totalMinor === null;
  }

  return (
    totalMinor ===
      composition.transactionFeesMinor + composition.ownFeesMinor &&
    (costCount > 0 || totalMinor === 0)
  );
}

function validBalanceWindow({
  balanceWindow,
  payout,
  composition,
}: PayoutDetail) {
  if (!balanceWindow) {
    return true;
  }

  const { fromAt, untilAt, readAt, currency } = balanceWindow;

  return (
    composition === null &&
    (payout.state === "not_attributable" ||
      payout.state === "waiting" ||
      payout.state === "not_read") &&
    currency === payout.currency &&
    Date.parse(fromAt) < Date.parse(untilAt) &&
    Date.parse(untilAt) <= Date.parse(readAt) &&
    validGroups(balanceWindow)
  );
}

export const payoutDetailSchema = payoutDetail
  .refine(validCostEvidence)
  .refine(validBalanceWindow);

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
