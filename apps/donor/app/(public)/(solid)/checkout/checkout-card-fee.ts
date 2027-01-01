import {
  CARD_RATE_BOUNDS_BPS,
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "@asym/api/donate/fee-policy";

import {
  CHECKOUT_WORDS,
  isCheckoutNumber,
  isCheckoutRecordValue,
} from "./checkout-words";
import type { CheckoutJsonValue } from "./checkout-words";

export const CARD_RATE_BEFORE_THE_CHOICE_BPS = 290;

export type OfferedFee = { startsTicked: boolean; rateBps: number };

export type FeeSetting = { offeredFee: OfferedFee | null; feeOff: boolean };

export const isCardRate = (value: CheckoutJsonValue): value is number =>
  isCheckoutNumber(value) &&
  Number.isInteger(value) &&
  value >= CARD_RATE_BOUNDS_BPS.min &&
  value <= CARD_RATE_BOUNDS_BPS.max;

export function offeredFeeFrom(value: CheckoutJsonValue): OfferedFee | null {
  if (!isCheckoutRecordValue(value)) {
    return null;
  }

  const { choice, rateBps } = value;

  if (
    (choice !== "optional_opt_in" && choice !== "optional_opt_out") ||
    !isCardRate(rateBps)
  ) {
    return null;
  }

  return { startsTicked: choice === "optional_opt_out", rateBps };
}

export function feeSettingFrom(value: CheckoutJsonValue): FeeSetting {
  return {
    offeredFee: offeredFeeFrom(value),
    feeOff: isCheckoutRecordValue(value) && value.choice === "off",
  };
}

export function feeChangeWords(
  beforeCents: number,
  afterCents: number,
  feeOff: boolean,
): string | null {
  if (beforeCents === afterCents) {
    return null;
  }

  if (afterCents > 0) {
    return CHECKOUT_WORDS.feeChangedToo;
  }

  return feeOff ? CHECKOUT_WORDS.feeGoneToo : CHECKOUT_WORDS.feeNotAdded;
}

export function feeCents(amountCents: number, cardRateBps: number | null) {
  if (cardRateBps === null || amountCents <= 0) {
    return 0;
  }

  return quoteGiftProcessingFee({
    giftAmountCents: amountCents,
    coverFees: true,
    paymentMethod: "card",
    cardRateBps,
  }).coverAmountCents;
}

export function cardRateOf(amountCents: number, fee: number): number | null {
  const { min, max } = CARD_RATE_BOUNDS_BPS;

  for (let rateBps = min; rateBps <= max; rateBps += 1) {
    if (feeCents(amountCents, rateBps) === fee) {
      return rateBps;
    }
  }

  return null;
}

export function withinBounds(
  amountCents: number,
  cardRateBps: number | null,
  fee = feeCents(amountCents, cardRateBps),
) {
  const total = amountCents + fee;

  return (
    total >= USD_GIFT_BOUNDS_CENTS.min && total <= USD_GIFT_BOUNDS_CENTS.max
  );
}
