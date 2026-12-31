import { describe, expect, it } from "vitest";

import {
  DEFAULT_CARD_FEE,
  GiftProcessingFeePolicyError,
  quoteGiftProcessingFee,
} from "../../src/donate/fee-policy";

/**
 * Gift processing-fee policy — integer-cents quotes for Guest Giving.
 *
 * Card/wallet estimates use Stripe's published US card-not-present rate
 * (2.9% + 30¢). ACH uses US bank debit 0.8% capped at $5. These are
 * estimates, not Stripe's eventual settlement fee.
 */

describe("quoteGiftProcessingFee — card", () => {
  it("grosses up a $100 gift so the estimated Stripe cut is covered", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "card",
    });

    expect(quote.giftAmountCents).toBe(10_000);
    expect(quote.chargedAmountCents).toBe(10_330);
    expect(quote.coverAmountCents).toBe(330);
    expect(quote.estimatedStripeFeeCents).toBe(330);
    expect(quote.coverFees).toBe(true);
    expect(quote.paymentMethod).toBe("card");
  });

  it("grosses up a $10 gift with the same percent-plus-fixed schedule", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 1000,
      coverFees: true,
      paymentMethod: "card",
    });

    expect(quote.chargedAmountCents).toBe(1061);
    expect(quote.coverAmountCents).toBe(61);
    expect(quote.estimatedStripeFeeCents).toBe(61);
  });

  it("still reports the cover extra when the donor is not covering", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: false,
      paymentMethod: "card",
    });

    expect(quote.chargedAmountCents).toBe(10_000);
    expect(quote.coverAmountCents).toBe(330);
    expect(quote.estimatedStripeFeeCents).toBe(320);
    expect(quote.coverFees).toBe(false);
  });
});

describe("quoteGiftProcessingFee — the organization's card rate", () => {
  it.each([
    { gift: 10_000, cardRateBps: 290, fee: 330 },
    { gift: 10_000, cardRateBps: 220, fee: 256 },
    { gift: 500, cardRateBps: 290, fee: 46 },
    { gift: 500, cardRateBps: 220, fee: 42 },
    { gift: 10_000, cardRateBps: 500, fee: 558 },
    { gift: 10_000, cardRateBps: 1, fee: 31 },
    { gift: 30, cardRateBps: 400, fee: 33 },
  ])(
    "adds $fee cents to $gift cents at $cardRateBps basis points",
    ({ gift, cardRateBps, fee }) => {
      const quote = quoteGiftProcessingFee({
        giftAmountCents: gift,
        coverFees: true,
        paymentMethod: "card",
        cardRateBps,
      });

      expect(quote.coverAmountCents).toBe(fee);
      expect(quote.chargedAmountCents).toBe(gift + fee);
    },
  );

  it("uses 2.9 % when no rate is given", () => {
    expect(DEFAULT_CARD_FEE).toEqual({
      choice: "optional_opt_out",
      rateBps: 290,
    });

    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "card",
    });

    expect(quote.coverAmountCents).toBe(330);
  });

  it.each([0, -1, 501, 290.5, Number.NaN])(
    "refuses a card rate of %s basis points",
    (cardRateBps) => {
      expect(() =>
        quoteGiftProcessingFee({
          giftAmountCents: 10_000,
          coverFees: true,
          paymentMethod: "card",
          cardRateBps,
        }),
      ).toThrow(GiftProcessingFeePolicyError);
    },
  );
});

describe("quoteGiftProcessingFee — wallet", () => {
  it("uses the same estimate as card", () => {
    const card = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "card",
    });

    const wallet = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "wallet",
    });

    expect(wallet.chargedAmountCents).toBe(card.chargedAmountCents);
    expect(wallet.coverAmountCents).toBe(card.coverAmountCents);
    expect(wallet.estimatedStripeFeeCents).toBe(card.estimatedStripeFeeCents);
    expect(wallet.paymentMethod).toBe("wallet");
  });
});

describe("quoteGiftProcessingFee — ACH", () => {
  it("grosses up a $100 gift under the 0.8% uncapped schedule", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "ach",
    });

    expect(quote.chargedAmountCents).toBe(10_081);
    expect(quote.coverAmountCents).toBe(81);
    expect(quote.estimatedStripeFeeCents).toBe(81);
  });

  it("still reports the cover extra when the donor is not covering ACH", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: false,
      paymentMethod: "ach",
    });

    expect(quote.chargedAmountCents).toBe(10_000);
    expect(quote.coverAmountCents).toBe(81);
    expect(quote.estimatedStripeFeeCents).toBe(80);
  });

  it("binds the $5 cap at a $620 gift", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 62_000,
      coverFees: true,
      paymentMethod: "ach",
    });

    expect(quote.chargedAmountCents).toBe(62_500);
    expect(quote.coverAmountCents).toBe(500);
    expect(quote.estimatedStripeFeeCents).toBe(500);
  });

  it("adds the $5 cap instead of uncapped gross-up at a $621 gift", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 62_100,
      coverFees: true,
      paymentMethod: "ach",
    });

    expect(quote.chargedAmountCents).toBe(62_600);
    expect(quote.coverAmountCents).toBe(500);
    expect(quote.estimatedStripeFeeCents).toBe(500);
  });
});

describe("quoteGiftProcessingFee — invalid input", () => {
  it("rejects a non-positive gift amount", () => {
    expect(() =>
      quoteGiftProcessingFee({
        giftAmountCents: 0,
        coverFees: true,
        paymentMethod: "card",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
  });

  it("rejects a non-integer gift amount", () => {
    expect(() =>
      quoteGiftProcessingFee({
        giftAmountCents: 1000.5,
        coverFees: true,
        paymentMethod: "card",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
  });

  it("rejects an unsafe integer-cent gift amount", () => {
    expect(() =>
      quoteGiftProcessingFee({
        giftAmountCents: Number.MAX_SAFE_INTEGER + 1,
        coverFees: false,
        paymentMethod: "card",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
  });

  it("rejects a cover-fees gross-up that overflows a safe integer", () => {
    expect(() =>
      quoteGiftProcessingFee({
        giftAmountCents: Number.MAX_SAFE_INTEGER,
        coverFees: true,
        paymentMethod: "card",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
  });

  it("rejects an unknown payment method at runtime", () => {
    const input: Parameters<typeof quoteGiftProcessingFee>[0] = {
      giftAmountCents: 10_000,
      coverFees: true,
      // @ts-expect-error Untrusted payment methods must fail at runtime as well as at compile time.
      paymentMethod: "paypal",
    };

    expect(() => quoteGiftProcessingFee(input)).toThrow(
      GiftProcessingFeePolicyError,
    );
  });
});
