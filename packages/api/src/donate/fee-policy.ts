export type GiftPaymentMethod = "card" | "ach" | "wallet";

export const PROCESSING_FEE_NAME = "Processing fee";

export const CARD_PROCESSING_FEE_NAME = "Card processing fee";

export const CARD_FEE_CHOICES = [
  "off",
  "optional_opt_in",
  "optional_opt_out",
] as const;

export type CardFeeChoice = (typeof CARD_FEE_CHOICES)[number];

export type CardFee = { choice: CardFeeChoice; rateBps: number };

export const CARD_RATE_BOUNDS_BPS = Object.freeze({ min: 1, max: 500 });

const DEFAULT_CARD_RATE_BPS = 290;

export const DEFAULT_CARD_FEE: Readonly<CardFee> = Object.freeze({
  choice: "optional_opt_out",
  rateBps: DEFAULT_CARD_RATE_BPS,
});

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

type PercentPlusFixedSchedule = {
  kind: "percent_plus_fixed";
  rateBps: number;
  fixedCents: number;
};

type PercentCappedSchedule = {
  kind: "percent_capped";
  percent: number;
  capCents: number;
};

type FeeSchedule = PercentPlusFixedSchedule | PercentCappedSchedule;

const WHOLE_BPS = 10_000;

const CARD_WALLET_FIXED_CENTS = 30;

const ACH_SCHEDULE: PercentCappedSchedule = {
  kind: "percent_capped",
  percent: 0.008,
  capCents: 500,
};

function cardSchedule(rateBps: number): PercentPlusFixedSchedule {
  if (
    !Number.isInteger(rateBps) ||
    rateBps < CARD_RATE_BOUNDS_BPS.min ||
    rateBps > CARD_RATE_BOUNDS_BPS.max
  ) {
    throw new GiftProcessingFeePolicyError(
      "The card rate must be 1 to 500 whole basis points.",
    );
  }

  return {
    kind: "percent_plus_fixed",
    rateBps,
    fixedCents: CARD_WALLET_FIXED_CENTS,
  };
}

function scheduleForPaymentMethod(
  paymentMethod: GiftPaymentMethod,
  cardRateBps: number,
): FeeSchedule {
  switch (paymentMethod) {
    case "card":
    case "wallet": {
      return cardSchedule(cardRateBps);
    }

    case "ach": {
      return ACH_SCHEDULE;
    }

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

function roundedCents(
  cents: number,
  numeratorBps: number,
  denominatorBps: number,
): number {
  const divisor = BigInt(denominatorBps) * 2n;
  const doubled = BigInt(cents) * BigInt(numeratorBps) * 2n;

  return Number((doubled + BigInt(denominatorBps)) / divisor);
}

function grossUpChargedCents(giftCents: number, schedule: FeeSchedule): number {
  switch (schedule.kind) {
    case "percent_plus_fixed": {
      return roundedCents(
        giftCents + schedule.fixedCents,
        WHOLE_BPS,
        WHOLE_BPS - schedule.rateBps,
      );
    }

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
    case "percent_plus_fixed": {
      return (
        roundedCents(chargedCents, schedule.rateBps, WHOLE_BPS) +
        schedule.fixedCents
      );
    }

    case "percent_capped": {
      return Math.min(
        Math.round(chargedCents * schedule.percent),
        schedule.capCents,
      );
    }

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
  cardRateBps?: number;
}): GiftProcessingFeeQuote {
  assertPositiveIntegerCents(input.giftAmountCents);

  const schedule = scheduleForPaymentMethod(
    input.paymentMethod,
    input.cardRateBps ?? DEFAULT_CARD_RATE_BPS,
  );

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
