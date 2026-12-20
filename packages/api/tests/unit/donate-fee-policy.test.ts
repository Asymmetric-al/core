import { describe, expect, it } from "vitest";

import {
  GiftProcessingFeePolicyError,
  giftProcessingFeeStripeMetadataEquals,
  quoteGiftProcessingFee,
  readStoredGiftProcessingFeeStripeMetadata,
  toGiftProcessingFeeStripeMetadata,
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

describe("readStoredGiftProcessingFeeStripeMetadata", () => {
  it("treats empty stored extras as a missing Gift quote", () => {
    expect(readStoredGiftProcessingFeeStripeMetadata(null)).toBeUndefined();
    expect(
      readStoredGiftProcessingFeeStripeMetadata(undefined),
    ).toBeUndefined();
    expect(readStoredGiftProcessingFeeStripeMetadata({})).toBeUndefined();
  });

  it("returns a valid stored Gift quote", () => {
    const extras = toGiftProcessingFeeStripeMetadata(
      quoteGiftProcessingFee({
        giftAmountCents: 10_000,
        coverFees: true,
        paymentMethod: "ach",
      }),
    );

    expect(readStoredGiftProcessingFeeStripeMetadata(extras)).toEqual(extras);
  });

  it("fails closed on malformed non-empty stored extras", () => {
    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata({ payment_method: "ach" }),
    ).toThrow(GiftProcessingFeePolicyError);
    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata([{ payment_method: "ach" }]),
    ).toThrow(/malformed/i);
  });

  it("fails closed when stored cent or cover_fees fields are not canonical", () => {
    const extras = toGiftProcessingFeeStripeMetadata(
      quoteGiftProcessingFee({
        giftAmountCents: 10_000,
        coverFees: true,
        paymentMethod: "ach",
      }),
    );

    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata({
        ...extras,
        gift_amount_cents: "abc",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata({
        ...extras,
        cover_fees: "yes",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata({
        ...extras,
        cover_amount_cents: "-1",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
    expect(() =>
      readStoredGiftProcessingFeeStripeMetadata({
        ...extras,
        estimated_fee_cents: "0100",
      }),
    ).toThrow(GiftProcessingFeePolicyError);
  });
});

describe("giftProcessingFeeStripeMetadataEquals", () => {
  it("treats ACH cover $100 and uncovered card $100.81 as colliding charged cents with different extras", () => {
    const achCover = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "ach",
    });

    const cardUncovered = quoteGiftProcessingFee({
      giftAmountCents: 10_081,
      coverFees: false,
      paymentMethod: "card",
    });

    expect(achCover.chargedAmountCents).toBe(10_081);
    expect(cardUncovered.chargedAmountCents).toBe(10_081);
    expect(
      giftProcessingFeeStripeMetadataEquals(
        toGiftProcessingFeeStripeMetadata(achCover),
        toGiftProcessingFeeStripeMetadata(cardUncovered),
      ),
    ).toBe(false);
  });

  it("matches identical fee extras field-for-field", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "ach",
    });

    const extras = toGiftProcessingFeeStripeMetadata(quote);

    expect(giftProcessingFeeStripeMetadataEquals(extras, { ...extras })).toBe(
      true,
    );
  });
});

describe("toGiftProcessingFeeStripeMetadata", () => {
  it("records applied cover extra as 0 when the donor is not covering", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: false,
      paymentMethod: "card",
    });

    expect(toGiftProcessingFeeStripeMetadata(quote)).toEqual({
      gift_amount_cents: "10000",
      cover_fees: "false",
      payment_method: "card",
      cover_amount_cents: "0",
      estimated_fee_cents: "320",
    });
  });

  it("records applied cover extra when the donor is covering", () => {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: 10_000,
      coverFees: true,
      paymentMethod: "ach",
    });

    expect(toGiftProcessingFeeStripeMetadata(quote)).toEqual({
      gift_amount_cents: "10000",
      cover_fees: "true",
      payment_method: "ach",
      cover_amount_cents: "81",
      estimated_fee_cents: "81",
    });
  });
});
