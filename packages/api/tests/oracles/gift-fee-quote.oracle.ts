import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
  type Verdict,
} from "@tanstack/oracles";
import fc from "fast-check";

import {
  quoteGiftProcessingFee,
  type GiftPaymentMethod,
} from "../../src/donate/fee-policy";

type Rate = { permille: bigint; fixedCents: bigint; capCents: bigint | null };

const PUBLISHED_RATES: Record<GiftPaymentMethod, Rate> = {
  card: { permille: 29n, fixedCents: 30n, capCents: null },
  wallet: { permille: 29n, fixedCents: 30n, capCents: null },
  ach: { permille: 8n, fixedCents: 0n, capCents: 500n },
};

const METHODS: ReadonlyArray<GiftPaymentMethod> = ["card", "wallet", "ach"];

const REFUSAL = "GiftProcessingFeePolicyError";

const LARGEST = BigInt(Number.MAX_SAFE_INTEGER);

type QuoteSeen = {
  gift: number;
  cover: number;
  charged: number;
  estimate: number;
  coverFees: boolean;
  method: GiftPaymentMethod;
};

type Outcome = { quote: QuoteSeen } | { refused: string };

function outcomeOf(
  gift: number,
  coverFees: boolean,
  method: GiftPaymentMethod,
): Outcome {
  try {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: gift,
      coverFees,
      paymentMethod: method,
    });
    return {
      quote: {
        gift: quote.giftAmountCents,
        cover: quote.coverAmountCents,
        charged: quote.chargedAmountCents,
        estimate: quote.estimatedStripeFeeCents,
        coverFees: quote.coverFees,
        method: quote.paymentMethod,
      },
    };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : "not an error" };
  }
}

function thousandthsOfEstimate(rate: Rate, charged: bigint): bigint {
  const uncapped = rate.permille * charged + rate.fixedCents * 1000n;
  return rate.capCents !== null && uncapped > rate.capCents * 1000n
    ? rate.capCents * 1000n
    : uncapped;
}

function allowedEstimates(rate: Rate, charged: number): Array<number> {
  const exact = thousandthsOfEstimate(rate, BigInt(charged));
  const below = exact / 1000n;
  return exact % 1000n === 0n
    ? [Number(below)]
    : [Number(below), Number(below + 1n)];
}

function coverMayOverflow(rate: Rate, gift: number): boolean {
  const g = BigInt(gift);
  const past = LARGEST + 1n;
  const uncappedBound =
    1000n * g + 1000n * rate.fixedCents + 1000n >
    (1000n - rate.permille) * past;
  const cappedBound = rate.capCents === null || g + rate.capCents + 1n > past;
  return uncappedBound && cappedBound;
}

type Owed = { rate: Rate; gift: number; refusalAllowed: boolean };

const seenAt = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value as
    Outcome | undefined;

const replaceAt = (
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  value: unknown,
) =>
  trace.map((observation) =>
    observation.checkpoint === checkpoint
      ? { ...observation, value }
      : observation,
  );

const quoteOf = (outcome: Outcome | undefined): QuoteSeen | undefined =>
  outcome !== undefined && "quote" in outcome ? outcome.quote : undefined;

const withQuote = (
  trace: ReadonlyArray<Observation>,
  change: (quote: QuoteSeen) => QuoteSeen,
) => {
  const quote = quoteOf(seenAt(trace, "quoted"));
  return quote === undefined
    ? trace
    : replaceAt(trace, "quoted", { quote: change(quote) });
};

function judgeRefusal(
  outcome: Outcome | undefined,
  owed: Owed,
  law: string,
): Verdict | undefined {
  if (outcome === undefined)
    return violation("quoted", "no quote was observed", law);
  if ("quote" in outcome) return undefined;
  if (outcome.refused !== REFUSAL)
    return violation("quoted", "the quote failed with another error", law, {
      actual: outcome,
      expected: { refused: REFUSAL },
    });
  return owed.refusalAllowed
    ? pass
    : violation(
        "quoted",
        "the quote refused a gift whose covered charge fits a safe integer",
        law,
        { actual: outcome, expected: "a quote" },
      );
}

type GiftRequest = { gift: number; method: GiftPaymentMethod };
type QuoteRequest = GiftRequest & { coverFees: boolean };

const giftCents = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 1_000 }), weight: 3 },
  { arbitrary: fc.integer({ min: 1, max: 99_999_999 }), weight: 4 },
  { arbitrary: fc.integer({ min: 61_000, max: 63_000 }), weight: 2 },
  {
    arbitrary: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
    weight: 1,
  },
  {
    arbitrary: fc.integer({
      min: Number.MAX_SAFE_INTEGER - 400_000_000_000_000,
      max: Number.MAX_SAFE_INTEGER,
    }),
    weight: 1,
  },
);

const paymentMethods = fc.constantFrom<GiftPaymentMethod>(...METHODS);

const quoteRequests: fc.Arbitrary<QuoteRequest> = fc.record({
  gift: giftCents,
  method: paymentMethods,
  coverFees: fc.boolean(),
});

const owedFor = (request: GiftRequest): Owed => ({
  rate: PUBLISHED_RATES[request.method],
  gift: request.gift,
  refusalAllowed: coverMayOverflow(
    PUBLISHED_RATES[request.method],
    request.gift,
  ),
});

const THE_ADR_FIGURE = "the ADR's own figure, a $100 card gift with cover";
const ONE_CENT = "a one-cent gift";
const ACH_CAP_BINDS = "an ACH charge the cap binds";
const ACH_CAP_EDGE = "an ACH charge exactly at the cap";
const WALLET = "a wallet gift";
const NO_COVER = "a gift without cover";
const PAST_THE_SAFE_LIMIT = "a covered charge past the safe limit";

const achCapBinds = (request: QuoteRequest) =>
  request.method === "ach" &&
  (request.coverFees ? request.gift > 62_000 : request.gift > 62_500);

function quoteRequestStates(request: QuoteRequest): Array<string> {
  return [
    ...(request.gift === 10_000 &&
    request.method === "card" &&
    request.coverFees
      ? [THE_ADR_FIGURE]
      : []),
    ...(request.gift === 1 ? [ONE_CENT] : []),
    ...(achCapBinds(request) ? [ACH_CAP_BINDS] : []),
    ...(request.method === "ach" && request.coverFees && request.gift === 62_000
      ? [ACH_CAP_EDGE]
      : []),
    ...(request.method === "wallet" ? [WALLET] : []),
    ...(request.coverFees ? [] : [NO_COVER]),
    ...(owedFor(request).refusalAllowed ? [PAST_THE_SAFE_LIMIT] : []),
  ];
}

const quoteRequest = (
  request: QuoteRequest,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe("quoted", outcomeOf(request.gift, request.coverFees, request.method));

function checkEstimate(
  _request: QuoteRequest,
  trace: ReadonlyArray<Observation>,
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "published rate");
  if (refusal !== undefined) return refusal;
  const quote = quoteOf(outcome);
  if (quote === undefined)
    return violation("quoted", "no quote", "published rate");
  const allowed = allowedEstimates(owed.rate, quote.charged);
  return allowed.includes(quote.estimate)
    ? pass
    : violation(
        "quoted",
        "the estimate is not the published rate on the charge, to the cent",
        "published rate",
        { actual: quote.estimate, expected: allowed },
      );
}

oracleProperty({
  id: "gift.fee-quote.estimates-the-published-rate",
  law: {
    statement:
      "For every positive whole-cent gift, payment method and cover choice, the quoted estimate is the method's published rate applied to the charged amount, rounded to a whole cent either way: 2.9% plus 30 cents for card and wallet, 0.8% capped at 500 cents for ACH.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Quotes estimated Stripe processing cost in integer cents by payment method."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "ACH uses US bank debit (`0.8%` capped at `$5`)."',
    ].join("\n"),
    limits:
      "The ADR fixes no rounding rule, so either whole cent next to the exact figure is accepted. A gift of zero or less is not generated: no accepted text decides it. Where some charge the gross-up allows would pass the largest safe integer, a refusal is accepted, with or without cover, because the quote reports the cover figure either way. What Stripe settles is not judged.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: quoteRequests,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      THE_ADR_FIGURE,
      ONE_CENT,
      ACH_CAP_BINDS,
      ACH_CAP_EDGE,
      WALLET,
      NO_COVER,
      PAST_THE_SAFE_LIMIT,
    ],
    constructed: [
      {
        name: THE_ADR_FIGURE,
        enters: [THE_ADR_FIGURE],
        build: (): QuoteRequest => ({
          gift: 10_000,
          method: "card",
          coverFees: true,
        }),
      },
      {
        name: ONE_CENT,
        enters: [ONE_CENT],
        build: (generated): QuoteRequest => ({ ...generated, gift: 1 }),
      },
      {
        name: ACH_CAP_BINDS,
        enters: [ACH_CAP_BINDS],
        build: (generated): QuoteRequest => ({
          gift: 62_501 + (generated.gift % 400),
          method: "ach",
          coverFees: generated.coverFees,
        }),
      },
      {
        name: ACH_CAP_EDGE,
        enters: [ACH_CAP_EDGE],
        build: (): QuoteRequest => ({
          gift: 62_000,
          method: "ach",
          coverFees: true,
        }),
      },
      {
        name: WALLET,
        enters: [WALLET],
        build: (generated): QuoteRequest => ({
          ...generated,
          method: "wallet",
        }),
      },
      {
        name: NO_COVER,
        enters: [NO_COVER],
        build: (generated): QuoteRequest => ({
          ...generated,
          coverFees: false,
        }),
      },
      {
        name: PAST_THE_SAFE_LIMIT,
        enters: [PAST_THE_SAFE_LIMIT],
        build: (generated): QuoteRequest => ({
          ...generated,
          gift: Number.MAX_SAFE_INTEGER,
        }),
      },
    ],
  },
  model: owedFor,
  reached: quoteRequestStates,
  driver: quoteRequest,
  check: checkEstimate,
  calibrations: [
    {
      name: "an estimate on the gift instead of the covered charge",
      law: "published rate",
      history: { constructed: THE_ADR_FIGURE },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({ ...quote, estimate: 320 })),
    },
    {
      name: "an ACH estimate that ignores the cap",
      law: "published rate",
      history: { constructed: ACH_CAP_BINDS },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          estimate: Math.round(quote.charged * 0.008),
        })),
    },
    {
      name: "a refusal of a one-cent gift",
      law: "published rate",
      history: { constructed: ONE_CENT },
      corrupt: (trace) => replaceAt(trace, "quoted", { refused: REFUSAL }),
    },
  ],
});

const giftRequests: fc.Arbitrary<GiftRequest> = fc.record({
  gift: giftCents,
  method: paymentMethods,
});

const ANY_METHOD_ONE_CENT = "a one-cent gift without cover";
const LARGE_GIFT_WITHOUT_COVER = "a gift near the safe limit without cover";

const giftWithoutCoverStates = (request: GiftRequest): Array<string> => [
  ...(request.gift === 1 ? [ANY_METHOD_ONE_CENT] : []),
  ...(request.method === "ach" && request.gift > 62_500 ? [ACH_CAP_BINDS] : []),
  ...(owedFor(request).refusalAllowed ? [LARGE_GIFT_WITHOUT_COVER] : []),
];

const quoteWithoutCover = (
  request: GiftRequest,
  observe: (checkpoint: string, value: unknown) => void,
) => observe("quoted", outcomeOf(request.gift, false, request.method));

function checkChargeIsGift(
  _request: GiftRequest,
  trace: ReadonlyArray<Observation>,
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "no cover");
  if (refusal !== undefined) return refusal;
  const quote = quoteOf(outcome);
  return (
    differs(
      "quoted",
      "no cover",
      quote === undefined
        ? outcome
        : {
            gift: quote.gift,
            charged: quote.charged,
            coverFees: quote.coverFees,
          },
      { gift: owed.gift, charged: owed.gift, coverFees: false },
    ) ?? pass
  );
}

oracleProperty({
  id: "gift.fee-quote.charges-the-gift-without-cover",
  law: {
    statement:
      "For every positive whole-cent gift and payment method, a quote without cover charges exactly the gift.",
    authority:
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "`cover_fees` defaults to `false` and `payment_method` defaults to `card` so older clients that omit the flags still charge the posted amount as the gift."',
    limits:
      "The cover figure a quote without cover reports is not judged: no accepted text says what it holds. Where some covered charge could pass the largest safe integer the quote may refuse instead, because that figure would not be a checked integer.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: giftRequests,
    runs: 100,
    fixedSeeds: [20261204],
    states: [ANY_METHOD_ONE_CENT, ACH_CAP_BINDS, LARGE_GIFT_WITHOUT_COVER],
    constructed: [
      {
        name: ANY_METHOD_ONE_CENT,
        enters: [ANY_METHOD_ONE_CENT],
        build: (generated): GiftRequest => ({ ...generated, gift: 1 }),
      },
      {
        name: ACH_CAP_BINDS,
        enters: [ACH_CAP_BINDS],
        build: (generated): GiftRequest => ({
          gift: 62_501 + (generated.gift % 400),
          method: "ach",
        }),
      },
      {
        name: LARGE_GIFT_WITHOUT_COVER,
        enters: [LARGE_GIFT_WITHOUT_COVER],
        build: (generated): GiftRequest => ({
          ...generated,
          gift: Number.MAX_SAFE_INTEGER,
        }),
      },
    ],
  },
  model: owedFor,
  reached: giftWithoutCoverStates,
  driver: quoteWithoutCover,
  check: checkChargeIsGift,
  calibrations: [
    {
      name: "a charge grossed up although the donor did not cover",
      law: "no cover",
      history: { constructed: ANY_METHOD_ONE_CENT },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({ ...quote, charged: quote.gift + 31 })),
    },
  ],
});

const ADR_FIGURE_COVERED = "the ADR's own figure, $100 by card";
const ONE_CENT_COVERED = "a one-cent gift with cover";
const ACH_COVER_AT_THE_CAP = "an ACH gift whose covered charge the cap binds";
const ACH_COVER_EDGE = "an ACH gift covered exactly at the cap";
const COVER_PAST_THE_SAFE_LIMIT = "a covered charge past the safe limit";

const coveredStates = (request: GiftRequest): Array<string> => [
  ...(request.gift === 10_000 && request.method === "card"
    ? [ADR_FIGURE_COVERED]
    : []),
  ...(request.gift === 1 ? [ONE_CENT_COVERED] : []),
  ...(request.method === "ach" && request.gift > 62_000
    ? [ACH_COVER_AT_THE_CAP]
    : []),
  ...(request.method === "ach" && request.gift === 62_000
    ? [ACH_COVER_EDGE]
    : []),
  ...(owedFor(request).refusalAllowed ? [COVER_PAST_THE_SAFE_LIMIT] : []),
];

const quoteWithCover = (
  request: GiftRequest,
  observe: (checkpoint: string, value: unknown) => void,
) => observe("quoted", outcomeOf(request.gift, true, request.method));

function checkCoverNetsGift(
  _request: GiftRequest,
  trace: ReadonlyArray<Observation>,
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "gross-up");
  if (refusal !== undefined) return refusal;
  const quote = quoteOf(outcome);
  if (quote === undefined) return violation("quoted", "no quote", "gross-up");
  const shape = differs(
    "quoted",
    "gross-up",
    { gift: quote.gift, cover: quote.cover, coverFees: quote.coverFees },
    {
      gift: owed.gift,
      cover: quote.charged - owed.gift,
      coverFees: true,
    },
    "the cover is not the charge less the gift",
  );
  if (shape !== undefined) return shape;
  if (!Number.isSafeInteger(quote.charged))
    return violation("quoted", "the charge is not a safe integer", "gross-up", {
      actual: quote.charged,
      expected: "a safe integer",
    });
  const allowed = allowedEstimates(owed.rate, quote.charged);
  return allowed.includes(quote.charged - owed.gift)
    ? pass
    : violation(
        "quoted",
        "the charge less the gift is not an estimate the rate allows on that charge",
        "gross-up",
        { actual: quote.charged - owed.gift, expected: allowed },
      );
}

oracleProperty({
  id: "gift.fee-quote.cover-nets-the-gift",
  law: {
    statement:
      "For every positive whole-cent gift and payment method, a quote with cover grosses the charge up: the charge less the gift is the cover, and it is an estimate the method's published rate allows on that charge, so the charge less that estimate is the gift.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Mixing a client-grossed `amount` with `cover_fees: true` would double gross-up. New checkout posts the gift (`100`), not `103.30`."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Gift intake could not distinguish gift from cover"',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Quotes estimated Stripe processing cost in integer cents by payment method."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "Where two charges both net the gift under the two roundings, either is accepted; the ADR fixes neither the rounding nor the smaller charge. The quote's own estimate is judged by the published-rate law, not required to equal the cover. A refusal is accepted only where some charge the gross-up allows would pass the largest safe integer. What Stripe settles, the SQL bounds and the fee-cover line are not judged.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: giftRequests,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      ADR_FIGURE_COVERED,
      ONE_CENT_COVERED,
      ACH_COVER_AT_THE_CAP,
      ACH_COVER_EDGE,
      COVER_PAST_THE_SAFE_LIMIT,
    ],
    constructed: [
      {
        name: ADR_FIGURE_COVERED,
        enters: [ADR_FIGURE_COVERED],
        build: (): GiftRequest => ({ gift: 10_000, method: "card" }),
      },
      {
        name: ONE_CENT_COVERED,
        enters: [ONE_CENT_COVERED],
        build: (generated): GiftRequest => ({ ...generated, gift: 1 }),
      },
      {
        name: ACH_COVER_AT_THE_CAP,
        enters: [ACH_COVER_AT_THE_CAP],
        build: (generated): GiftRequest => ({
          gift: 62_001 + (generated.gift % 1_000),
          method: "ach",
        }),
      },
      {
        name: ACH_COVER_EDGE,
        enters: [ACH_COVER_EDGE],
        build: (): GiftRequest => ({ gift: 62_000, method: "ach" }),
      },
      {
        name: COVER_PAST_THE_SAFE_LIMIT,
        enters: [COVER_PAST_THE_SAFE_LIMIT],
        build: (generated): GiftRequest => ({
          ...generated,
          gift: Number.MAX_SAFE_INTEGER,
        }),
      },
    ],
  },
  model: owedFor,
  reached: coveredStates,
  driver: quoteWithCover,
  check: checkCoverNetsGift,
  calibrations: [
    {
      name: "a gross-up that leaves out the fixed 30 cents",
      law: "gross-up",
      history: { constructed: ADR_FIGURE_COVERED },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_299,
          cover: 299,
        })),
    },
    {
      name: "a cover of the fee on the gift rather than on the charge",
      law: "gross-up",
      history: { constructed: ADR_FIGURE_COVERED },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_320,
          cover: 320,
        })),
    },
    {
      name: "an ACH cover past the cap",
      law: "gross-up",
      history: { constructed: ACH_COVER_AT_THE_CAP },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: quote.gift + 501,
          cover: 501,
        })),
    },
    {
      name: "a charge that passes the safe limit",
      law: "gross-up",
      history: { constructed: COVER_PAST_THE_SAFE_LIMIT },
      corrupt: (trace) =>
        replaceAt(trace, "quoted", {
          quote: {
            gift: Number.MAX_SAFE_INTEGER,
            cover: 0,
            charged: Number.MAX_SAFE_INTEGER,
            estimate: 0,
            coverFees: true,
            method: "card",
          },
        }),
    },
  ],
});

type CardOrWallet = { gift: number; coverFees: boolean };

const cardOrWalletRequests: fc.Arbitrary<CardOrWallet> = fc.record({
  gift: giftCents,
  coverFees: fc.boolean(),
});

const WALLET_WITH_COVER = "a wallet gift with cover";
const WALLET_WITHOUT_COVER = "a wallet gift without cover";

const cardOrWalletStates = (request: CardOrWallet): Array<string> => [
  request.coverFees ? WALLET_WITH_COVER : WALLET_WITHOUT_COVER,
];

const owedSameAsCard = (): string => "the card quote, under the wallet's name";

const withoutMethod = (outcome: Outcome | undefined) =>
  outcome !== undefined && "quote" in outcome
    ? { ...outcome.quote, method: "either" }
    : outcome;

const quoteCardAndWallet = (
  request: CardOrWallet,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe("quoted", {
    card: outcomeOf(request.gift, request.coverFees, "card"),
    wallet: outcomeOf(request.gift, request.coverFees, "wallet"),
  });

function checkWalletAsCard(
  _request: CardOrWallet,
  trace: ReadonlyArray<Observation>,
): Verdict {
  const seen = trace.find((observation) => observation.checkpoint === "quoted")
    ?.value as { card: Outcome; wallet: Outcome } | undefined;
  if (seen === undefined)
    return violation("quoted", "no quotes were observed", "wallet as card");
  const walletQuote = quoteOf(seen.wallet);
  if (walletQuote !== undefined && walletQuote.method !== "wallet")
    return violation(
      "quoted",
      "the wallet quote names another method",
      "wallet as card",
      { actual: walletQuote.method, expected: "wallet" },
    );
  return (
    differs(
      "quoted",
      "wallet as card",
      withoutMethod(seen.wallet),
      withoutMethod(seen.card),
      "the wallet quote differs from the card quote",
    ) ?? pass
  );
}

oracleProperty({
  id: "gift.fee-quote.quotes-wallet-as-card",
  law: {
    statement:
      "For every positive whole-cent gift and cover choice, the wallet quote is the card quote under the wallet's name: the same charge, cover and estimate, or the same refusal.",
    authority:
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`)."',
    limits:
      "Whether either quote is right is judged by the other laws; this one judges only that the two agree.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: cardOrWalletRequests,
    runs: 100,
    fixedSeeds: [20261204],
    states: [WALLET_WITH_COVER, WALLET_WITHOUT_COVER],
    constructed: [
      {
        name: WALLET_WITH_COVER,
        enters: [WALLET_WITH_COVER],
        build: (generated): CardOrWallet => ({ ...generated, coverFees: true }),
      },
      {
        name: WALLET_WITHOUT_COVER,
        enters: [WALLET_WITHOUT_COVER],
        build: (generated): CardOrWallet => ({
          ...generated,
          coverFees: false,
        }),
      },
    ],
  },
  model: owedSameAsCard,
  reached: cardOrWalletStates,
  driver: quoteCardAndWallet,
  check: checkWalletAsCard,
  calibrations: [
    {
      name: "a wallet quoted at the ACH rate",
      law: "wallet as card",
      history: { constructed: WALLET_WITH_COVER },
      corrupt: (trace, request) =>
        replaceAt(trace, "quoted", {
          card: outcomeOf(request.gift, true, "card"),
          wallet: outcomeOf(request.gift, true, "ach"),
        }),
    },
  ],
});

type UncountedGift = {
  name: string;
  gift: number;
  method: GiftPaymentMethod;
  coverFees: boolean;
};

const uncountedGifts: ReadonlyArray<UncountedGift> = [
  { name: "half a cent", gift: 0.5, method: "card", coverFees: true },
  { name: "a cent and a half", gift: 1.5, method: "card", coverFees: false },
  {
    name: "a hundred dollars and a hundredth of a cent",
    gift: 10_000.01,
    method: "ach",
    coverFees: true,
  },
  {
    name: "a fraction by wallet",
    gift: 99.5,
    method: "wallet",
    coverFees: true,
  },
  { name: "not a number", gift: Number.NaN, method: "card", coverFees: true },
  {
    name: "positive infinity",
    gift: Number.POSITIVE_INFINITY,
    method: "card",
    coverFees: false,
  },
  {
    name: "negative infinity",
    gift: Number.NEGATIVE_INFINITY,
    method: "ach",
    coverFees: true,
  },
  {
    name: "one past the largest safe integer",
    gift: Number.MAX_SAFE_INTEGER + 1,
    method: "card",
    coverFees: false,
  },
  {
    name: "two to the sixtieth",
    gift: 2 ** 60,
    method: "ach",
    coverFees: false,
  },
];

const labelCase = (history: { name: string }) => history.name;

const owedRefusal = (): Outcome => ({ refused: REFUSAL });

const quoteUncountedGift = (
  history: UncountedGift,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe("quoted", outcomeOf(history.gift, history.coverFees, history.method));

const checkUncountedRefused = (
  _history: UncountedGift,
  trace: ReadonlyArray<Observation>,
  owed: Outcome,
) => differs("quoted", "whole cents", seenAt(trace, "quoted"), owed) ?? pass;

oracleProperty({
  id: "gift.fee-quote.refuses-uncounted-gifts",
  law: {
    statement:
      "For every gift that is not a safe integer count of cents (a fraction of a cent, a non-finite number, or a count past the largest safe integer), quoting refuses it, whatever the method and cover choice.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Quotes estimated Stripe processing cost in integer cents by payment method."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "A fixed list of uncounted gifts. A gift of zero or less is not asserted: no accepted text decides whether a quote refuses it. The message of the refusal is not judged.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: { enumerated: uncountedGifts },
  label: labelCase,
  model: owedRefusal,
  driver: quoteUncountedGift,
  check: checkUncountedRefused,
  calibrations: [
    {
      name: "a fraction of a cent rounded and quoted",
      law: "whole cents",
      history: { enumerated: "a cent and a half" },
      corrupt: (trace) =>
        replaceAt(trace, "quoted", {
          quote: {
            gift: 2,
            cover: 33,
            charged: 2,
            estimate: 30,
            coverFees: false,
            method: "card",
          },
        }),
    },
  ],
});
