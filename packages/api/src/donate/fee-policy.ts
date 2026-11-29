import { MoneyError, parseMoneyToMinorUnits } from "../money";

/**
 * Gift processing-fee policy for Guest Giving.
 *
 * Quotes the estimated Stripe processing cost in integer cents so checkout UI
 * and Gift intake share one Core module. Checkout stays a thin adapter: it
 * never owns rates, rounding, or gross-up.
 *
 * These figures are estimates of Stripe's published US rates, not the fee
 * Stripe eventually settles. Card and wallet use 2.9% + 30¢ (card-not-present).
 * ACH uses 0.8% capped at $5. International card rates are not estimated here.
 *
 * Tenant processor-cost attribution (ADR-0060) is a different concern. This
 * module is the donor cover-fees opt-in that grosses up the charged Gift.
 */

export type GiftPaymentMethod = "card" | "ach" | "wallet";

export const USD_GIFT_BOUNDS_CENTS = Object.freeze({
  min: 50,
  max: 99_999_999,
});

export class GiftProcessingFeePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GiftProcessingFeePolicyError";
  }
}

export type GiftProcessingFeeQuote = {
  giftAmountCents: number;
  /** Extra the donor would add if covering, even when coverFees is false. */
  coverAmountCents: number;
  chargedAmountCents: number;
  estimatedStripeFeeCents: number;
  coverFees: boolean;
  paymentMethod: GiftPaymentMethod;
};

export type GiftProcessingFeeStripeMetadata = {
  gift_amount_cents: string;
  cover_fees: string;
  payment_method: GiftPaymentMethod;
  cover_amount_cents: string;
  estimated_fee_cents: string;
};

const USD_CURRENCY = "usd";

type PercentPlusFixedSchedule = {
  kind: "percent_plus_fixed";
  percent: number;
  fixedCents: number;
};

type PercentCappedSchedule = {
  kind: "percent_capped";
  percent: number;
  capCents: number;
};

type FeeSchedule = PercentPlusFixedSchedule | PercentCappedSchedule;

const CARD_WALLET_SCHEDULE: PercentPlusFixedSchedule = {
  kind: "percent_plus_fixed",
  percent: 0.029,
  fixedCents: 30,
};

const ACH_SCHEDULE: PercentCappedSchedule = {
  kind: "percent_capped",
  percent: 0.008,
  capCents: 500,
};

function scheduleForPaymentMethod(
  paymentMethod: GiftPaymentMethod,
): FeeSchedule {
  switch (paymentMethod) {
    case "card":
    case "wallet":
      return CARD_WALLET_SCHEDULE;
    case "ach":
      return ACH_SCHEDULE;
    default: {
      const exhaustive: never = paymentMethod;
      throw new GiftProcessingFeePolicyError(
        `Unknown gift payment method: ${String(exhaustive)}`,
      );
    }
  }
}

function assertPositiveIntegerCents(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new GiftProcessingFeePolicyError(
      "Gift amount must be a positive integer in cents.",
    );
  }
}

function assertSafeIntegerCents(value: number, message: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new GiftProcessingFeePolicyError(message);
  }
}

function normalizeGiftCurrency(currency: string | undefined): string {
  if (currency == null || currency.trim().length === 0) {
    return USD_CURRENCY;
  }
  return currency.trim().toLowerCase();
}

export function assertUsdGiftCurrency(currency: string | undefined): void {
  if (normalizeGiftCurrency(currency) !== USD_CURRENCY) {
    throw new GiftProcessingFeePolicyError(
      "Gift processing-fee policy currently supports USD only.",
    );
  }
}

function grossUpChargedCents(giftCents: number, schedule: FeeSchedule): number {
  switch (schedule.kind) {
    case "percent_plus_fixed":
      return Math.round(
        (giftCents + schedule.fixedCents) / (1 - schedule.percent),
      );
    case "percent_capped": {
      const uncappedCharged = Math.round(giftCents / (1 - schedule.percent));
      const uncappedFee = Math.round(uncappedCharged * schedule.percent);
      if (uncappedFee <= schedule.capCents) {
        return uncappedCharged;
      }
      return giftCents + schedule.capCents;
    }
    default: {
      const exhaustive: never = schedule;
      throw new GiftProcessingFeePolicyError(
        `Unknown fee schedule: ${String(exhaustive)}`,
      );
    }
  }
}

function estimateStripeFeeCents(
  chargedCents: number,
  schedule: FeeSchedule,
): number {
  switch (schedule.kind) {
    case "percent_plus_fixed":
      return Math.round(chargedCents * schedule.percent) + schedule.fixedCents;
    case "percent_capped":
      return Math.min(
        Math.round(chargedCents * schedule.percent),
        schedule.capCents,
      );
    default: {
      const exhaustive: never = schedule;
      throw new GiftProcessingFeePolicyError(
        `Unknown fee schedule: ${String(exhaustive)}`,
      );
    }
  }
}

export function quoteGiftProcessingFee(input: {
  giftAmountCents: number;
  coverFees: boolean;
  paymentMethod: GiftPaymentMethod;
}): GiftProcessingFeeQuote {
  assertPositiveIntegerCents(input.giftAmountCents);
  const schedule = scheduleForPaymentMethod(input.paymentMethod);
  const coveredChargedCents = grossUpChargedCents(
    input.giftAmountCents,
    schedule,
  );
  assertSafeIntegerCents(
    coveredChargedCents,
    "Covered gift charge overflowed a safe integer.",
  );
  const coverAmountCents = coveredChargedCents - input.giftAmountCents;
  const chargedAmountCents = input.coverFees
    ? coveredChargedCents
    : input.giftAmountCents;

  return {
    giftAmountCents: input.giftAmountCents,
    coverAmountCents,
    chargedAmountCents,
    estimatedStripeFeeCents: estimateStripeFeeCents(
      chargedAmountCents,
      schedule,
    ),
    coverFees: input.coverFees,
    paymentMethod: input.paymentMethod,
  };
}

export function resolveGiftIntakeCharge(input: {
  amount: string | number;
  coverFees: boolean;
  paymentMethod: GiftPaymentMethod;
  currency?: string;
}): GiftProcessingFeeQuote {
  if (typeof input.amount === "number" && !Number.isFinite(input.amount)) {
    throw new GiftProcessingFeePolicyError(
      "Gift amount must be a finite number.",
    );
  }
  assertUsdGiftCurrency(input.currency);

  let giftAmountCents: number;
  try {
    giftAmountCents = parseMoneyToMinorUnits(
      input.amount,
      normalizeGiftCurrency(input.currency),
    );
  } catch (error) {
    if (error instanceof MoneyError)
      throw new GiftProcessingFeePolicyError(error.message);
    throw error;
  }

  return quoteGiftProcessingFee({
    giftAmountCents,
    coverFees: input.coverFees,
    paymentMethod: input.paymentMethod,
  });
}

export function toGiftProcessingFeeStripeMetadata(
  quote: GiftProcessingFeeQuote,
): GiftProcessingFeeStripeMetadata {
  const appliedCoverCents = quote.coverFees ? quote.coverAmountCents : 0;

  return {
    gift_amount_cents: String(quote.giftAmountCents),
    cover_fees: quote.coverFees ? "true" : "false",
    payment_method: quote.paymentMethod,
    cover_amount_cents: String(appliedCoverCents),
    estimated_fee_cents: String(quote.estimatedStripeFeeCents),
  };
}

export function parseGiftProcessingFeeStripeMetadata(
  value: unknown,
): GiftProcessingFeeStripeMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const paymentMethod = record.payment_method;
  if (
    paymentMethod !== "card" &&
    paymentMethod !== "ach" &&
    paymentMethod !== "wallet"
  ) {
    return undefined;
  }

  const giftAmountCents = parseStoredFeeExtrasCentString(
    record.gift_amount_cents,
  );
  const coverFees = record.cover_fees;
  const coverAmountCents = parseStoredFeeExtrasCentString(
    record.cover_amount_cents,
  );
  const estimatedFeeCents = parseStoredFeeExtrasCentString(
    record.estimated_fee_cents,
  );
  if (
    giftAmountCents == null ||
    (coverFees !== "true" && coverFees !== "false") ||
    coverAmountCents == null ||
    estimatedFeeCents == null
  ) {
    return undefined;
  }

  return {
    gift_amount_cents: giftAmountCents,
    cover_fees: coverFees,
    payment_method: paymentMethod,
    cover_amount_cents: coverAmountCents,
    estimated_fee_cents: estimatedFeeCents,
  };
}

function parseStoredFeeExtrasCentString(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return undefined;
  }

  return value;
}

function isEmptyStoredFeeExtras(value: unknown): boolean {
  if (value == null) {
    return true;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.keys(value as Record<string, unknown>).length === 0;
}

export function readStoredGiftProcessingFeeStripeMetadata(
  value: unknown,
): GiftProcessingFeeStripeMetadata | undefined {
  if (isEmptyStoredFeeExtras(value)) {
    return undefined;
  }

  const parsed = parseGiftProcessingFeeStripeMetadata(value);
  if (!parsed) {
    throw new GiftProcessingFeePolicyError(
      "Stored donation saga fee extras are malformed.",
    );
  }
  return parsed;
}

export function giftProcessingFeeStripeMetadataEquals(
  left: GiftProcessingFeeStripeMetadata,
  right: GiftProcessingFeeStripeMetadata,
): boolean {
  return (
    left.gift_amount_cents === right.gift_amount_cents &&
    left.cover_fees === right.cover_fees &&
    left.payment_method === right.payment_method &&
    left.cover_amount_cents === right.cover_amount_cents &&
    left.estimated_fee_cents === right.estimated_fee_cents
  );
}
