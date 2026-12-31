import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation, Verdict } from "@tanstack/oracles";
import * as fc from "fast-check";
import { z } from "zod";

import { replaceAt, seenAt as valueAt } from "./observations";
import {
  GiftProcessingFeePolicyError,
  quoteGiftProcessingFee,
} from "../../src/donate/fee-policy";
import type { GiftPaymentMethod } from "../../src/donate/fee-policy";

type Rate = { bps: bigint; fixedCents: bigint; capCents: bigint | null };

const PUBLISHED_RATES: Record<GiftPaymentMethod, Rate> = {
  card: { bps: 290n, fixedCents: 30n, capCents: null },
  wallet: { bps: 290n, fixedCents: 30n, capCents: null },
  ach: { bps: 80n, fixedCents: 0n, capCents: 500n },
};

const WHOLE = 10_000n;

const METHODS = [
  "card",
  "wallet",
  "ach",
] as const satisfies readonly GiftPaymentMethod[];

const LARGEST = BigInt(Number.MAX_SAFE_INTEGER);

const quoteSchema = z.strictObject({
  gift: z.number(),
  cover: z.number(),
  charged: z.number(),
  estimate: z.number(),
  coverFees: z.boolean(),
  method: z.enum(METHODS),
});

const outcomeSchema = z.union([
  z.strictObject({ quote: quoteSchema }),
  z.strictObject({ refused: z.literal(true) }),
  z.strictObject({ crash: z.literal(true) }),
]);

const pairSchema = z.strictObject({
  card: outcomeSchema,
  wallet: outcomeSchema,
});

type QuoteSeen = z.infer<typeof quoteSchema>;

type Outcome = z.infer<typeof outcomeSchema>;

function outcomeOf(
  gift: number,
  coverFees: boolean,
  method: GiftPaymentMethod,
  cardRateBps?: number,
): Outcome {
  try {
    const quote = quoteGiftProcessingFee({
      giftAmountCents: gift,
      coverFees,
      paymentMethod: method,
      ...(cardRateBps !== undefined && { cardRateBps }),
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
    return error instanceof GiftProcessingFeePolicyError
      ? { refused: true }
      : { crash: true };
  }
}

function exactEstimate(rate: Rate, charged: bigint): bigint {
  const uncapped = rate.bps * charged + rate.fixedCents * WHOLE;

  return rate.capCents !== null && uncapped > rate.capCents * WHOLE
    ? rate.capCents * WHOLE
    : uncapped;
}

function allowedEstimates(rate: Rate, charged: number): number[] {
  const exact = exactEstimate(rate, BigInt(charged));
  const below = exact / WHOLE;

  return exact % WHOLE === 0n
    ? [Number(below)]
    : [Number(below), Number(below + 1n)];
}

function coverMayOverflow(rate: Rate, gift: number): boolean {
  const g = BigInt(gift);
  const past = LARGEST + 1n;

  const uncappedBound =
    WHOLE * g + WHOLE * rate.fixedCents + WHOLE > (WHOLE - rate.bps) * past;

  const cappedBound = rate.capCents === null || g + rate.capCents + 1n > past;

  return uncappedBound && cappedBound;
}

type Owed = { rate: Rate; gift: number; refusalAllowed: boolean };

const seenAt = (trace: readonly Observation[], checkpoint: string) =>
  outcomeSchema.safeParse(valueAt(trace, checkpoint)).data;

const quoteOf = (outcome: Outcome | undefined): QuoteSeen | undefined =>
  outcome !== undefined && "quote" in outcome ? outcome.quote : undefined;

const withQuote = (
  trace: readonly Observation[],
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
  if (outcome === undefined) {
    return violation("quoted", "no quote was observed", law);
  }

  if ("quote" in outcome) {
    return undefined;
  }

  if ("crash" in outcome) {
    return violation("quoted", "the quote failed with another error", law, {
      actual: outcome,
      expected: { refused: true },
    });
  }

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
  { arbitrary: fc.integer({ min: 1, max: 1000 }), weight: 3 },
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

const safeChargeEdgeName = (method: GiftPaymentMethod, gift: number) =>
  `${method} gift of ${gift} cents at the safe-charge boundary`;

const safeChargeEdges = METHODS.flatMap((method) => {
  const lastGift =
    method === "ach" ? Number.MAX_SAFE_INTEGER - 500 : 8_745_990_476_353_472;

  return [lastGift, lastGift + 1].map((gift) => ({
    name: safeChargeEdgeName(method, gift),
    gift,
    method,
  }));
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

function quoteRequestStates(request: QuoteRequest): string[] {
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
  request: QuoteRequest,
  trace: readonly Observation[],
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "published rate");

  if (refusal !== undefined) {
    return refusal;
  }

  const quote = quoteOf(outcome);

  if (quote === undefined) {
    return violation("quoted", "no quote", "published rate");
  }

  const method = differs(
    "quoted",
    "published rate",
    quote.method,
    request.method,
    "the quote names another payment method",
  );

  if (method !== undefined) {
    return method;
  }

  if (!Number.isSafeInteger(quote.charged)) {
    return violation(
      "quoted",
      "the rate needs a checked charge in cents",
      "published rate",
      { actual: quote.charged, expected: "a safe integer" },
    );
  }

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
      "For every positive whole-cent gift, payment method and cover choice, the quote names the requested method and reports its published fee on the charge to either adjacent whole cent: 2.9% plus 30 cents for card and wallet, 0.8% capped at 500 cents for ACH.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Quotes estimated Stripe processing cost in integer cents by payment method."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "ACH uses US bank debit (`0.8%` capped at `$5`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Newly quoted Guest Giving rows require stored extras, including `payment_method`, so recovery can bind card vs ACH."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "Either adjacent cent is allowed for the estimate. Successful quotes are checked for typed methods and positive safe-integer gifts. An overflowing possible gross-up permits a policy refusal with either cover choice. The driver recognizes the exported policy error. Storage, recovery, intake defaults and Stripe settlement are outside this quote.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: quoteRequests,
    runs: 100,
    fixedSeeds: [20_261_204],
    fixed: [
      ...METHODS.map((method) => ({
        name: `$100 by ${method}`,
        method,
        gift: 10_000,
      })),
      ...safeChargeEdges,
    ].flatMap(({ name, gift, method }) =>
      [false, true].map((coverFees) => ({
        name: `${name} with cover ${coverFees}`,
        history: { gift, method, coverFees },
      })),
    ),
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
          gift: 62_563 + (generated.gift % 400),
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
      name: "an ACH quote reported as card",
      law: "published rate",
      difference: "the quote names another payment method",
      history: { constructed: ACH_CAP_EDGE },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({ ...quote, method: "card" })),
    },
    {
      name: "a refusal of a one-cent gift",
      law: "published rate",
      history: { constructed: ONE_CENT },
      corrupt: (trace) => replaceAt(trace, "quoted", { refused: true }),
    },
  ],
});

const giftRequests: fc.Arbitrary<GiftRequest> = fc.record({
  gift: giftCents,
  method: paymentMethods,
});

const ANY_METHOD_ONE_CENT = "a one-cent gift without cover";
const LARGE_GIFT_WITHOUT_COVER = "a gift near the safe limit without cover";

const giftWithoutCoverStates = (request: GiftRequest): string[] => [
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
  trace: readonly Observation[],
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "no cover");

  if (refusal !== undefined) {
    return refusal;
  }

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
      "This function receives both flags explicitly. The cited intake default explains why the uncovered charge is the gift. Applying defaults to omitted flags belongs to the caller. The cover field is unspecified when cover is off. The quote may refuse if a possible covered charge would overflow. Only the exported policy error is observed as refusal.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: giftRequests,
    runs: 100,
    fixedSeeds: [20_261_204],
    fixed: safeChargeEdges.map(({ name, gift, method }) => ({
      name,
      history: { gift, method },
    })),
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

const coveredStates = (request: GiftRequest): string[] => [
  ...safeChargeEdges.flatMap((edge) =>
    edge.method === request.method && edge.gift === request.gift
      ? [edge.name]
      : [],
  ),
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

function checkCoverIsAnEstimate(
  trace: readonly Observation[],
  owed: Owed,
): Verdict {
  const outcome = seenAt(trace, "quoted");
  const refusal = judgeRefusal(outcome, owed, "gross-up");

  if (refusal !== undefined) {
    return refusal;
  }

  const quote = quoteOf(outcome);

  if (quote === undefined) {
    return violation("quoted", "no quote", "gross-up");
  }

  const grossUpGap = differs(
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

  if (grossUpGap !== undefined) {
    return grossUpGap;
  }

  if (!Number.isSafeInteger(quote.charged)) {
    return violation("quoted", "the charge is not a safe integer", "gross-up", {
      actual: quote.charged,
      expected: "a safe integer",
    });
  }

  const allowed = allowedEstimates(owed.rate, quote.charged);

  if (!allowed.includes(quote.charged - owed.gift)) {
    return violation(
      "quoted",
      "the charge less the gift is not an estimate the rate allows on that charge",
      "gross-up",
      { actual: quote.charged - owed.gift, expected: allowed },
    );
  }

  return pass;
}

function checkCoverNetsGift(
  request: GiftRequest,
  trace: readonly Observation[],
  owed: Owed,
): Verdict {
  const estimate = checkCoverIsAnEstimate(trace, owed);
  const quote = quoteOf(seenAt(trace, "quoted"));

  if (estimate !== pass || quote === undefined) {
    return estimate;
  }

  if (request.method === "card" && owed.gift === 10_000) {
    return (
      differs(
        "quoted",
        "gross-up",
        quote.charged,
        10_330,
        "the covered charge differs from the ADR's $100 card example",
      ) ?? pass
    );
  }

  return pass;
}

oracleProperty({
  id: "gift.fee-quote.cover-nets-the-gift",
  law: {
    statement:
      "For every positive whole-cent gift and payment method, a quote with cover grosses the charge up: the charge less the gift is the cover, and it is an estimate the method's published rate allows on that charge, so the charge less that estimate is the gift. A covered $100 card gift is charged $103.30.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Mixing a client-grossed `amount` with `cover_fees: true` would double gross-up. New checkout posts the gift (`100`), not `103.30`."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "ACH uses US bank debit (`0.8%` capped at `$5`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Quotes estimated Stripe processing cost in integer cents by payment method."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "Outside the stated $100 card example and its wallet counterpart, every safe charge whose cover meets the published rate to either adjacent cent is allowed, including near the ACH cap. The reported estimate can independently take either adjacent cent. A possible overflowing charge permits a refusal observed through the exported policy error. Settlement, SQL bounds and the fee-cover line are outside this function.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: giftRequests,
    runs: 100,
    fixedSeeds: [20_261_204],
    states: [
      ...safeChargeEdges.map((edge) => edge.name),
      ADR_FIGURE_COVERED,
      ONE_CENT_COVERED,
      ACH_COVER_AT_THE_CAP,
      ACH_COVER_EDGE,
      COVER_PAST_THE_SAFE_LIMIT,
    ],
    constructed: [
      ...safeChargeEdges.map(({ name, gift, method }) => ({
        name,
        enters: [name],
        build: (): GiftRequest => ({ gift, method }),
      })),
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
          gift: 62_001 + (generated.gift % 1000),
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
      name: "a covered $100 card gift charged one cent below the ADR figure",
      law: "gross-up",
      difference: "the covered charge differs from the ADR's $100 card example",
      history: { constructed: ADR_FIGURE_COVERED },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_329,
          cover: 329,
        })),
    },
    {
      name: "a charge that passes the safe limit",
      law: "gross-up",
      difference: "the charge is not a safe integer",
      history: {
        constructed: safeChargeEdgeName("ach", Number.MAX_SAFE_INTEGER - 499),
      },
      corrupt: (trace, request) =>
        replaceAt(trace, "quoted", {
          quote: {
            gift: request.gift,
            cover: 500,
            charged: request.gift + 500,
            estimate: 500,
            coverFees: true,
            method: "ach",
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

const cardOrWalletStates = (request: CardOrWallet): string[] => [
  request.coverFees ? WALLET_WITH_COVER : WALLET_WITHOUT_COVER,
];

const owedSameAsCard = (): string => "the card quote, under the wallet's name";

const withoutMethod = (outcome: Outcome | undefined) =>
  outcome !== undefined && "quote" in outcome
    ? {
        ...outcome.quote,
        cover: outcome.quote.coverFees ? outcome.quote.cover : undefined,
        method: "either",
      }
    : outcome;

const quoteCardAndWallet = (
  request: CardOrWallet,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe("quoted", {
    card: outcomeOf(request.gift, request.coverFees, "card"),
    wallet: outcomeOf(request.gift, request.coverFees, "wallet"),
  });

const observedPair = (trace: readonly Observation[]) =>
  pairSchema.safeParse(valueAt(trace, "quoted")).data;

function withWallet(trace: readonly Observation[], change: Partial<QuoteSeen>) {
  const pair = observedPair(trace);
  const wallet = quoteOf(pair?.wallet);

  return pair === undefined || wallet === undefined
    ? undefined
    : replaceAt(trace, "quoted", {
        ...pair,
        wallet: { quote: { ...wallet, ...change } },
      });
}

function checkWalletAsCard(
  _request: CardOrWallet,
  trace: readonly Observation[],
): Verdict {
  const seen = observedPair(trace);

  if (seen === undefined) {
    return violation("quoted", "no quotes were observed", "wallet as card");
  }

  if ("crash" in seen.wallet || "crash" in seen.card) {
    return violation("quoted", "a quote crashed", "wallet as card", {
      actual: seen,
      expected: "quotes or policy refusals",
    });
  }

  const cardQuote = quoteOf(seen.card);

  if (cardQuote !== undefined && cardQuote.method !== "card") {
    return violation(
      "quoted",
      "the card quote names another method",
      "wallet as card",
      { actual: cardQuote.method, expected: "card" },
    );
  }

  const walletQuote = quoteOf(seen.wallet);

  if (walletQuote !== undefined && walletQuote.method !== "wallet") {
    return violation(
      "quoted",
      "the wallet quote names another method",
      "wallet as card",
      { actual: walletQuote.method, expected: "wallet" },
    );
  }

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
      "For every positive whole-cent gift and cover choice, the wallet quote is the card quote under the wallet's name: the same charge, estimate and applied cover, or the same refusal.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`)."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "Newly quoted Guest Giving rows require stored extras, including `payment_method`, so recovery can bind card vs ACH."',
    ].join("\n"),
    limits:
      "Only typed card and wallet quotes are compared. Cover is compared when applied. The separate rate and gross-up laws check amounts, the driver recognizes the exported policy error, and metadata storage is outside this function.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: cardOrWalletRequests,
    runs: 100,
    fixedSeeds: [20_261_204],
    fixed: [
      {
        name: "a $100 card and wallet gift with cover",
        history: { gift: 10_000, coverFees: true },
      },
    ],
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
      difference: "the wallet quote differs from the card quote",
      history: { fixed: "a $100 card and wallet gift with cover" },
      corrupt: (trace) =>
        withWallet(trace, { charged: 10_081, cover: 81, estimate: 81 }),
    },
    {
      name: "wallet amounts under the card name",
      law: "wallet as card",
      difference: "the wallet quote names another method",
      history: { fixed: "a $100 card and wallet gift with cover" },
      corrupt: (trace) => withWallet(trace, { method: "card" }),
    },
  ],
});

const uncountedGifts = fc
  .double()
  .filter((gift) => !Number.isSafeInteger(gift));

const fixedUncountedGifts = [
  { name: "half a cent", history: 0.5 },
  { name: "a cent and a half", history: 1.5 },
  { name: "a hundred dollars and a hundredth of a cent", history: 10_000.01 },
  { name: "a fraction by wallet", history: 99.5 },
  { name: "not a number", history: Number.NaN },
  { name: "positive infinity", history: Number.POSITIVE_INFINITY },
  { name: "negative infinity", history: Number.NEGATIVE_INFINITY },
  {
    name: "one past the largest safe integer",
    history: Number.MAX_SAFE_INTEGER + 1,
  },
  { name: "two to the sixtieth", history: 2 ** 60 },
];

const NEAR_ABOVE = "a fraction just above a positive whole cent";
const NEAR_BELOW = "a fraction just below a positive whole cent";
const UNSAFE_POSITIVE = "a positive unsafe integer";
const UNSAFE_NEGATIVE = "a negative unsafe integer";
const OTHER_FRACTION = "another fractional cent";

function uncountedGiftStates(gift: number): string[] {
  if (Number.isNaN(gift)) {
    return ["not a number"];
  }

  if (gift === Infinity) {
    return ["positive infinity"];
  }

  if (gift === -Infinity) {
    return ["negative infinity"];
  }

  if (Number.isInteger(gift)) {
    return [gift > 0 ? UNSAFE_POSITIVE : UNSAFE_NEGATIVE];
  }

  const nearest = Math.round(gift);

  if (nearest > 0 && Math.abs(gift - nearest) < 1e-4) {
    return [gift > nearest ? NEAR_ABOVE : NEAR_BELOW];
  }

  return [OTHER_FRACTION];
}

function nearbyFraction(generated: number, direction: 1 | -1): number {
  const whole =
    1 +
    (Number.isFinite(generated)
      ? Math.trunc(Math.abs(generated)) % 100_000
      : 0);

  return whole + direction * whole * Number.EPSILON;
}

const uncountedCases = [
  { name: NEAR_ABOVE, build: (base: number) => nearbyFraction(base, 1) },
  { name: NEAR_BELOW, build: (base: number) => nearbyFraction(base, -1) },
  { name: OTHER_FRACTION, build: () => -1.5 },
  { name: "not a number", build: () => Number.NaN },
  { name: "positive infinity", build: () => Infinity },
  { name: "negative infinity", build: () => -Infinity },
  { name: UNSAFE_POSITIVE, build: () => Number.MAX_SAFE_INTEGER + 1 },
  { name: UNSAFE_NEGATIVE, build: () => Number.MIN_SAFE_INTEGER - 1 },
];

const owedRefusal = (): Outcome => ({ refused: true });

function quoteUncountedGift(
  gift: number,
  observe: (checkpoint: string, value: unknown) => void,
): void {
  for (const method of METHODS) {
    for (const coverFees of [false, true]) {
      observe(`${method}/${coverFees}`, outcomeOf(gift, coverFees, method));
    }
  }
}

function checkUncountedRefused(
  _gift: number,
  trace: readonly Observation[],
  owed: Outcome,
): Verdict {
  for (const method of METHODS) {
    for (const coverFees of [false, true]) {
      const checkpoint = `${method}/${coverFees}`;

      const wrong = differs(
        checkpoint,
        "whole cents",
        seenAt(trace, checkpoint),
        owed,
      );

      if (wrong !== undefined) {
        return wrong;
      }
    }
  }

  return pass;
}

oracleProperty({
  id: "gift.fee-quote.refuses-uncounted-gifts",
  law: {
    statement:
      "For every gift that is not a safe integer count of cents (a fraction of a cent, a non-finite number, or a count past the largest safe integer), quoting refuses it, whatever the method and cover choice.",
    authority: [
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "Every sampled invalid number is tried with all three typed methods and both cover choices. Zero and negative safe integers are outside this law. The driver recognizes a deliberate refusal by the exported policy error class. Any other exception is observed as a crash. The ADR prescribes no error class, name or message.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: uncountedGifts,
    runs: 100,
    fixedSeeds: [20_261_204],
    fixed: fixedUncountedGifts,
    states: uncountedCases.map(({ name }) => name),
    constructed: uncountedCases.map(({ name, build }) => ({
      name,
      enters: [name],
      build,
    })),
  },
  reached: uncountedGiftStates,
  model: owedRefusal,
  driver: quoteUncountedGift,
  check: checkUncountedRefused,
  calibrations: [
    {
      name: "a fraction of a cent rounded and quoted",
      law: "whole cents",
      history: { fixed: "a cent and a half" },
      corrupt: (trace) =>
        replaceAt(trace, "card/false", {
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

type RatedRequest = QuoteRequest & { cardRateBps: number };

const ratedRequests: fc.Arbitrary<RatedRequest> = fc.record({
  gift: giftCents,
  method: paymentMethods,
  coverFees: fc.boolean(),
  cardRateBps: fc.integer({ min: 1, max: 500 }),
});

const LOWEST_CARD_RATE = "a card gift at the lowest rate, one basis point";
const HIGHEST_CARD_RATE = "a card gift at the highest rate, 5%";
const NONPROFIT_CARD_RATE = "a covered $100 card gift at 2.2%";
const RATED_WALLET = "a wallet gift at the organization's rate";
const RATED_WITHOUT_COVER = "a card gift without cover at another rate";
const ACH_BESIDE_A_CARD_RATE = "an ACH gift beside a card rate of 5%";
const RATED_PAST_THE_SAFE_LIMIT = "a covered charge at 5% past the safe limit";

const owedAtTheRate = ({ gift, method, cardRateBps }: RatedRequest): Owed => {
  const rate =
    method === "ach"
      ? PUBLISHED_RATES.ach
      : { ...PUBLISHED_RATES[method], bps: BigInt(cardRateBps) };

  return { rate, gift, refusalAllowed: coverMayOverflow(rate, gift) };
};

const ratedStates = (request: RatedRequest): string[] => [
  ...(request.method === "card" && request.cardRateBps === 1
    ? [LOWEST_CARD_RATE]
    : []),
  ...(request.method === "card" && request.cardRateBps === 500
    ? [HIGHEST_CARD_RATE]
    : []),
  ...(request.method === "card" &&
  request.cardRateBps === 220 &&
  request.gift === 10_000 &&
  request.coverFees
    ? [NONPROFIT_CARD_RATE]
    : []),
  ...(request.method === "wallet" ? [RATED_WALLET] : []),
  ...(request.method === "card" && !request.coverFees
    ? [RATED_WITHOUT_COVER]
    : []),
  ...(request.method === "ach" && request.cardRateBps === 500
    ? [ACH_BESIDE_A_CARD_RATE]
    : []),
  ...(request.cardRateBps === 500 && owedAtTheRate(request).refusalAllowed
    ? [RATED_PAST_THE_SAFE_LIMIT]
    : []),
];

const quoteAtTheRate = (
  { gift, coverFees, method, cardRateBps }: RatedRequest,
  observe: (checkpoint: string, value: unknown) => void,
) => observe("quoted", outcomeOf(gift, coverFees, method, cardRateBps));

function checkQuoteAtTheRate(
  request: RatedRequest,
  trace: readonly Observation[],
  owed: Owed,
): Verdict {
  const estimate = checkEstimate(request, trace, owed);

  if (estimate !== pass || quoteOf(seenAt(trace, "quoted")) === undefined) {
    return estimate;
  }

  return request.coverFees
    ? checkCoverIsAnEstimate(trace, owed)
    : checkChargeIsGift(request, trace, owed);
}

oracleProperty({
  id: "gift.fee-quote.uses-the-organizations-card-rate",
  law: {
    statement:
      "For every positive whole-cent gift, cover choice and card rate of 1 to 500 whole basis points, a card or wallet quote uses that rate: its estimate is that share of the charge plus 30 cents, to either adjacent cent, and the charge is the gift, or with cover the gift plus such an estimate. An ACH quote keeps its published rate whatever the card rate is.",
    authority: [
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "The card rate comes from the organization."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "it in whole basis points, above 0 and at most 5%."',
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "The formula, the rounding and the fixed 30 cents stay in `fee-policy.ts`, and the ACH estimate is unchanged."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "Either adjacent cent is allowed for the estimate and for the applied cover. A possible overflowing charge permits a refusal. Which rate an organization saved, whether it offers the fee, and the comparison with the present setting belong to intake and the database.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: ratedRequests,
    runs: 100,
    fixedSeeds: [20_261_228],
    states: [
      LOWEST_CARD_RATE,
      HIGHEST_CARD_RATE,
      NONPROFIT_CARD_RATE,
      RATED_WALLET,
      RATED_WITHOUT_COVER,
      ACH_BESIDE_A_CARD_RATE,
      RATED_PAST_THE_SAFE_LIMIT,
    ],
    constructed: [
      {
        name: LOWEST_CARD_RATE,
        enters: [LOWEST_CARD_RATE],
        build: (): RatedRequest => ({
          gift: 10_000,
          method: "card",
          coverFees: true,
          cardRateBps: 1,
        }),
      },
      {
        name: HIGHEST_CARD_RATE,
        enters: [HIGHEST_CARD_RATE],
        build: (): RatedRequest => ({
          gift: 10_000,
          method: "card",
          coverFees: true,
          cardRateBps: 500,
        }),
      },
      {
        name: NONPROFIT_CARD_RATE,
        enters: [NONPROFIT_CARD_RATE],
        build: (): RatedRequest => ({
          gift: 10_000,
          method: "card",
          coverFees: true,
          cardRateBps: 220,
        }),
      },
      {
        name: RATED_WALLET,
        enters: [RATED_WALLET],
        build: (generated): RatedRequest => ({
          ...generated,
          method: "wallet",
        }),
      },
      {
        name: RATED_WITHOUT_COVER,
        enters: [RATED_WITHOUT_COVER],
        build: (generated): RatedRequest => ({
          ...generated,
          method: "card",
          coverFees: false,
        }),
      },
      {
        name: ACH_BESIDE_A_CARD_RATE,
        enters: [ACH_BESIDE_A_CARD_RATE],
        build: (): RatedRequest => ({
          gift: 10_000,
          method: "ach",
          coverFees: true,
          cardRateBps: 500,
        }),
      },
      {
        name: RATED_PAST_THE_SAFE_LIMIT,
        enters: [RATED_PAST_THE_SAFE_LIMIT],
        build: (generated): RatedRequest => ({
          ...generated,
          gift: Number.MAX_SAFE_INTEGER,
          method: "card",
          cardRateBps: 500,
        }),
      },
    ],
  },
  model: owedAtTheRate,
  reached: ratedStates,
  driver: quoteAtTheRate,
  check: checkQuoteAtTheRate,
  calibrations: [
    {
      name: "the default 2.9% for an organization with 2.2%",
      law: "published rate",
      history: { constructed: NONPROFIT_CARD_RATE },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_330,
          cover: 330,
          estimate: 330,
        })),
    },
    {
      name: "a right estimate beside a cover of 2.9%",
      law: "gross-up",
      history: { constructed: NONPROFIT_CARD_RATE },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_330,
          cover: 330,
          estimate: 257,
        })),
    },
    {
      name: "a refusal of the highest rate",
      law: "published rate",
      history: { constructed: HIGHEST_CARD_RATE },
      corrupt: (trace) => replaceAt(trace, "quoted", { refused: true }),
    },
    {
      name: "an ACH gift quoted at the card rate",
      law: "published rate",
      history: { constructed: ACH_BESIDE_A_CARD_RATE },
      corrupt: (trace) =>
        withQuote(trace, (quote) => ({
          ...quote,
          charged: 10_558,
          cover: 558,
          estimate: 558,
        })),
    },
    {
      name: "a fee charged although the donor took it off",
      law: "no cover",
      history: { constructed: RATED_WITHOUT_COVER },
      corrupt: (trace, request) =>
        withQuote(trace, (quote) => {
          const charged = request.gift + 1;

          return {
            ...quote,
            charged,
            estimate:
              allowedEstimates(owedAtTheRate(request).rate, charged)[0] ?? 0,
          };
        }),
    },
  ],
});

const isCardRate = (rate: number) =>
  Number.isInteger(rate) && rate >= 1 && rate <= 500;

const refusedCardRates = fc
  .oneof(
    fc.double(),
    fc.double({ min: 0, max: 501, noNaN: true }),
    fc.integer({ min: -1000, max: 2000 }),
  )
  .filter((rate) => !isCardRate(rate));

const RATE_OF_NOTHING = "a rate of nothing";
const RATE_BELOW_NOTHING = "a rate below nothing";
const RATE_ABOVE_THE_LIMIT = "a rate one basis point above 5%";
const RATE_IN_PART = "part of a basis point inside the limits";
const RATE_NOT_A_NUMBER = "a rate that is not a number";
const RATE_WITHOUT_END = "a rate without end";

const refusedRateCases = [
  { name: RATE_OF_NOTHING, rate: 0 },
  { name: RATE_BELOW_NOTHING, rate: -1 },
  { name: RATE_ABOVE_THE_LIMIT, rate: 501 },
  { name: RATE_IN_PART, rate: 220.5 },
  { name: RATE_NOT_A_NUMBER, rate: Number.NaN },
  { name: RATE_WITHOUT_END, rate: Infinity },
];

const refusedRateStates = (rate: number): string[] =>
  refusedRateCases.flatMap((known) =>
    Object.is(known.rate, rate) ? [known.name] : [],
  );

const CARD_AND_WALLET = ["card", "wallet"] as const;

function quoteAtARefusedRate(
  rate: number,
  observe: (checkpoint: string, value: unknown) => void,
): void {
  for (const method of CARD_AND_WALLET) {
    for (const coverFees of [false, true]) {
      observe(
        `${method}/${coverFees}`,
        outcomeOf(10_000, coverFees, method, rate),
      );
    }
  }
}

function checkRateRefused(
  _rate: number,
  trace: readonly Observation[],
  owed: Outcome,
): Verdict {
  for (const method of CARD_AND_WALLET) {
    for (const coverFees of [false, true]) {
      const checkpoint = `${method}/${coverFees}`;

      const wrong = differs(
        checkpoint,
        "card rate limits",
        seenAt(trace, checkpoint),
        owed,
      );

      if (wrong !== undefined) {
        return wrong;
      }
    }
  }

  return pass;
}

oracleProperty({
  id: "gift.fee-quote.refuses-card-rates-outside-the-limits",
  law: {
    statement:
      "For every card rate that is not a whole number of basis points above 0 and at most 5%, quoting a card or wallet gift refuses it, whatever the cover choice.",
    authority:
      'docs/adr/0118-gift-processing-fee-policy-lives-in-core.md :: "it in whole basis points, above 0 and at most 5%."',
    limits:
      "Each rate is tried on one $100 gift. An ACH quote beside such a rate is outside this law. The driver recognizes a deliberate refusal by the exported policy error class. The staff form, the route and the database check the limits on their own.",
  },
  owns: ["src/donate/fee-policy.ts#quoteGiftProcessingFee"],
  histories: {
    arbitrary: refusedCardRates,
    runs: 100,
    fixedSeeds: [20_261_228],
    states: refusedRateCases.map(({ name }) => name),
    constructed: refusedRateCases.map(({ name, rate }) => ({
      name,
      enters: [name],
      build: () => rate,
    })),
  },
  model: owedRefusal,
  reached: refusedRateStates,
  driver: quoteAtARefusedRate,
  check: checkRateRefused,
  calibrations: [
    {
      name: "a gift quoted without a rate",
      law: "card rate limits",
      history: { constructed: RATE_OF_NOTHING },
      corrupt: (trace) =>
        replaceAt(trace, "wallet/true", {
          quote: {
            gift: 10_000,
            cover: 30,
            charged: 10_030,
            estimate: 30,
            coverFees: true,
            method: "wallet",
          },
        }),
    },
  ],
});
