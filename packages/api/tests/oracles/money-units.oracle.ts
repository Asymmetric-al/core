import {
  differs,
  oracleProperty,
  pass,
  type Observation,
} from "@tanstack/oracles";
import fc from "fast-check";

import {
  CURRENCY_METADATA,
  fromStripeMinorUnits,
  parseMoneyToMinorUnits,
  toStripeMinorUnits,
  type StripeMoneyOperation,
} from "../../src/money";

type Outcome = { units: number } | { refused: string };

const REFUSED: Outcome = { refused: "MoneyError" };

const SUPPORTED_CODES = Object.keys(CURRENCY_METADATA);

const UNKNOWN_CODES = [
  "ZZZ",
  "XXX",
  "XAU",
  "US",
  "USDD",
  "",
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
];

function tableExponent(code: string): number {
  const entry = CURRENCY_METADATA[code];
  if (entry === undefined) throw new Error(`no metadata for ${code}`);
  return entry.exponent;
}

function exactDecimal(units: bigint, exponent: number): string {
  const magnitude = units < 0n ? -units : units;
  const digits = magnitude.toString().padStart(exponent + 1, "0");
  const major =
    exponent === 0
      ? digits
      : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
  return `${units < 0n ? "-" : ""}${major}`;
}

function outcomeOf(run: () => number): Outcome {
  try {
    return { units: run() };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : "not an error" };
  }
}

const seenAt = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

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

type ExactAmount = { code: string; units: number };
type ExactPlan = ExactAmount & { text: string };

const NO_UNITS = "no units";
const LARGEST_AMOUNT = "the largest safe amount";
const NEGATIVE_AMOUNT = "a negative amount";
const NO_MINOR_UNIT = "a currency with no minor unit";
const THREE_DECIMALS = "a currency with three decimals";
const FOUR_DECIMALS = "a currency with four decimals";

const exactAmounts: fc.Arbitrary<ExactAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  units: fc.maxSafeInteger(),
});

const planExactAmount = (amount: ExactAmount): ExactPlan => ({
  ...amount,
  text: exactDecimal(BigInt(amount.units), tableExponent(amount.code)),
});

const owedUnits = (plan: ExactPlan): Outcome => ({ units: plan.units });

function exactAmountStates(plan: ExactPlan): Array<string> {
  const exponent = tableExponent(plan.code);
  return [
    ...(plan.units === 0 ? [NO_UNITS] : []),
    ...(plan.units === Number.MAX_SAFE_INTEGER ? [LARGEST_AMOUNT] : []),
    ...(plan.units < 0 ? [NEGATIVE_AMOUNT] : []),
    ...(exponent === 0 ? [NO_MINOR_UNIT] : []),
    ...(exponent === 3 ? [THREE_DECIMALS] : []),
    ...(exponent === 4 ? [FOUR_DECIMALS] : []),
  ];
}

const parseExactAmount = (
  plan: ExactPlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.text, plan.code)),
  );

const checkParsed =
  (law: string) =>
  (_plan: unknown, trace: ReadonlyArray<Observation>, owed: Outcome) =>
    differs("parsed", law, seenAt(trace, "parsed"), owed) ?? pass;

const checkExactUnits = checkParsed("exact units");

oracleProperty({
  id: "money.parse.exact-units",
  law: {
    statement:
      "For every supported currency and every safe-integer count of minor units, parsing the exact decimal of that count returns the count.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits:
      "The exponent of each currency is read from the metadata table, which the ADR makes the authority; the table is not checked against ISO 4217 here. Decimals with a plus sign, surrounding spaces or extra zero digits are not generated: no accepted text decides them. Number inputs are not generated.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: exactAmounts,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      NO_UNITS,
      LARGEST_AMOUNT,
      NEGATIVE_AMOUNT,
      NO_MINOR_UNIT,
      THREE_DECIMALS,
      FOUR_DECIMALS,
    ],
    constructed: [
      {
        name: NO_UNITS,
        enters: [NO_UNITS],
        build: (generated): ExactAmount => ({ ...generated, units: 0 }),
      },
      {
        name: LARGEST_AMOUNT,
        enters: [LARGEST_AMOUNT],
        build: (generated): ExactAmount => ({
          ...generated,
          units: Number.MAX_SAFE_INTEGER,
        }),
      },
      {
        name: NEGATIVE_AMOUNT,
        enters: [NEGATIVE_AMOUNT],
        build: (generated): ExactAmount => ({
          ...generated,
          units: -1 - Math.abs(generated.units % 1_000_000),
        }),
      },
      {
        name: NO_MINOR_UNIT,
        enters: [NO_MINOR_UNIT],
        build: (generated): ExactAmount => ({ ...generated, code: "JPY" }),
      },
      {
        name: THREE_DECIMALS,
        enters: [THREE_DECIMALS],
        build: (generated): ExactAmount => ({ ...generated, code: "BHD" }),
      },
      {
        name: FOUR_DECIMALS,
        enters: [FOUR_DECIMALS],
        build: (generated): ExactAmount => ({ ...generated, code: "CLF" }),
      },
    ],
  },
  resolve: planExactAmount,
  model: owedUnits,
  reached: exactAmountStates,
  driver: parseExactAmount,
  check: checkExactUnits,
  calibrations: [
    {
      name: "a parse that loses one unit",
      law: "exact units",
      history: { constructed: LARGEST_AMOUNT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "parsed", { units: plan.units - 1 }),
    },
    {
      name: "a parse that drops the sign",
      law: "exact units",
      history: { constructed: NEGATIVE_AMOUNT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "parsed", { units: -plan.units }),
    },
  ],
});

type WholeAmount = { code: string; whole: number };

const WHOLE_NUMBER_IN_THREE_DECIMALS =
  "a whole number in a three-decimal currency";
const NEGATIVE_WHOLE_NUMBER = "a negative whole number";

const wholeAmounts: fc.Arbitrary<WholeAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  whole: fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
});

const owedWholeUnits = (plan: WholeAmount): Outcome => ({
  units: Number(BigInt(plan.whole) * 10n ** BigInt(tableExponent(plan.code))),
});

const wholeAmountStates = (plan: WholeAmount): Array<string> => [
  ...(tableExponent(plan.code) === 3 ? [WHOLE_NUMBER_IN_THREE_DECIMALS] : []),
  ...(plan.whole < 0 ? [NEGATIVE_WHOLE_NUMBER] : []),
];

const parseWholeNumber = (
  plan: WholeAmount,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.whole, plan.code)),
  );

const checkWholeUnits = checkParsed("exact units");

oracleProperty({
  id: "money.parse.reads-whole-numbers",
  law: {
    statement:
      "For every supported currency and every whole number of major units given as a number, parsing returns that many major units counted in minor units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits:
      "Whole numbers within one billion of zero. Numbers with a fraction are not generated: what a binary fraction owes is not decided beyond refusing extra precision.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: wholeAmounts,
    runs: 100,
    fixedSeeds: [20261204],
    states: [WHOLE_NUMBER_IN_THREE_DECIMALS, NEGATIVE_WHOLE_NUMBER],
    constructed: [
      {
        name: WHOLE_NUMBER_IN_THREE_DECIMALS,
        enters: [WHOLE_NUMBER_IN_THREE_DECIMALS],
        build: (generated): WholeAmount => ({ ...generated, code: "KWD" }),
      },
      {
        name: NEGATIVE_WHOLE_NUMBER,
        enters: [NEGATIVE_WHOLE_NUMBER],
        build: (generated): WholeAmount => ({
          ...generated,
          whole: -1 - Math.abs(generated.whole % 1_000_000),
        }),
      },
    ],
  },
  model: owedWholeUnits,
  reached: wholeAmountStates,
  driver: parseWholeNumber,
  check: checkWholeUnits,
  calibrations: [
    {
      name: "a parse that counts a whole number as minor units",
      law: "exact units",
      history: { constructed: WHOLE_NUMBER_IN_THREE_DECIMALS },
      corrupt: (trace, plan) =>
        replaceAt(trace, "parsed", { units: plan.whole }),
    },
  ],
});

type FinerAmount = {
  code: string;
  units: number;
  zerosBefore: number;
  lastDigit: number;
};
type FinerPlan = FinerAmount & { text: string };

const ONE_DIGIT_TOO_FINE = "one digit beyond the smallest unit";
const FRACTION_OF_A_WHOLE_UNIT = "a fraction in a currency with no minor unit";
const ZEROS_THEN_A_DIGIT = "zeros and then a digit beyond the smallest unit";

const finerAmounts: fc.Arbitrary<FinerAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  units: fc.maxSafeInteger(),
  zerosBefore: fc.integer({ min: 0, max: 3 }),
  lastDigit: fc.integer({ min: 1, max: 9 }),
});

function planFinerAmount(amount: FinerAmount): FinerPlan {
  const exponent = tableExponent(amount.code);
  const exact = exactDecimal(BigInt(amount.units), exponent);
  const finer = `${"0".repeat(amount.zerosBefore)}${amount.lastDigit}`;
  return {
    ...amount,
    text: exponent === 0 ? `${exact}.${finer}` : `${exact}${finer}`,
  };
}

const owedRefusal = (): Outcome => REFUSED;

function finerAmountStates(plan: FinerPlan): Array<string> {
  return [
    ...(plan.zerosBefore === 0 ? [ONE_DIGIT_TOO_FINE] : [ZEROS_THEN_A_DIGIT]),
    ...(tableExponent(plan.code) === 0 ? [FRACTION_OF_A_WHOLE_UNIT] : []),
  ];
}

const parseFinerAmount = (
  plan: FinerPlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.text, plan.code)),
  );

const checkPrecisionRefused = checkParsed("precision");

oracleProperty({
  id: "money.parse.refuses-finer-precision",
  law: {
    statement:
      "For every supported currency and every decimal that carries a non-zero digit beyond the currency's smallest unit, parsing refuses the amount and returns no units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits:
      "Up to four digits beyond the smallest unit. The exponent comes from the metadata table.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: finerAmounts,
    runs: 100,
    fixedSeeds: [20261204],
    states: [ONE_DIGIT_TOO_FINE, ZEROS_THEN_A_DIGIT, FRACTION_OF_A_WHOLE_UNIT],
    constructed: [
      {
        name: ONE_DIGIT_TOO_FINE,
        enters: [ONE_DIGIT_TOO_FINE],
        build: (generated): FinerAmount => ({ ...generated, zerosBefore: 0 }),
      },
      {
        name: ZEROS_THEN_A_DIGIT,
        enters: [ZEROS_THEN_A_DIGIT],
        build: (generated): FinerAmount => ({ ...generated, zerosBefore: 3 }),
      },
      {
        name: FRACTION_OF_A_WHOLE_UNIT,
        enters: [FRACTION_OF_A_WHOLE_UNIT, ONE_DIGIT_TOO_FINE],
        build: (generated): FinerAmount => ({
          ...generated,
          code: "JPY",
          zerosBefore: 0,
        }),
      },
    ],
  },
  resolve: planFinerAmount,
  model: owedRefusal,
  reached: finerAmountStates,
  driver: parseFinerAmount,
  check: checkPrecisionRefused,
  calibrations: [
    {
      name: "a parse that silently drops the extra digits",
      law: "precision",
      history: { constructed: ONE_DIGIT_TOO_FINE },
      corrupt: (trace, plan) =>
        replaceAt(trace, "parsed", { units: plan.units }),
    },
  ],
});

type UnsafeAmount = { code: string; beyond: number; negative: boolean };
type UnsafePlan = UnsafeAmount & { text: string };

const ONE_PAST_THE_LIMIT = "one unit past the largest safe amount";
const PAST_THE_NEGATIVE_LIMIT = "past the most negative safe amount";

const unsafeAmounts: fc.Arbitrary<UnsafeAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  beyond: fc.integer({ min: 1, max: 1_000_000 }),
  negative: fc.boolean(),
});

function planUnsafeAmount(amount: UnsafeAmount): UnsafePlan {
  const magnitude = BigInt(Number.MAX_SAFE_INTEGER) + BigInt(amount.beyond);
  return {
    ...amount,
    text: exactDecimal(
      amount.negative ? -magnitude : magnitude,
      tableExponent(amount.code),
    ),
  };
}

const unsafeAmountStates = (plan: UnsafePlan): Array<string> => [
  ...(plan.beyond === 1 && !plan.negative ? [ONE_PAST_THE_LIMIT] : []),
  ...(plan.negative ? [PAST_THE_NEGATIVE_LIMIT] : []),
];

const parseUnsafeAmount = (
  plan: UnsafePlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.text, plan.code)),
  );

const checkUnsafeRefused = checkParsed("checked integers");

oracleProperty({
  id: "money.parse.refuses-unsafe-magnitudes",
  law: {
    statement:
      "For every supported currency and every decimal whose exact count of minor units is not a safe integer, parsing refuses the amount.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    limits:
      "Counts up to one million units past the safe-integer limit on either side.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: unsafeAmounts,
    runs: 50,
    fixedSeeds: [20261204],
    states: [ONE_PAST_THE_LIMIT, PAST_THE_NEGATIVE_LIMIT],
    constructed: [
      {
        name: ONE_PAST_THE_LIMIT,
        enters: [ONE_PAST_THE_LIMIT],
        build: (generated): UnsafeAmount => ({
          ...generated,
          beyond: 1,
          negative: false,
        }),
      },
      {
        name: PAST_THE_NEGATIVE_LIMIT,
        enters: [PAST_THE_NEGATIVE_LIMIT],
        build: (generated): UnsafeAmount => ({ ...generated, negative: true }),
      },
    ],
  },
  resolve: planUnsafeAmount,
  model: owedRefusal,
  reached: unsafeAmountStates,
  driver: parseUnsafeAmount,
  check: checkUnsafeRefused,
  calibrations: [
    {
      name: "a parse that returns the nearest float",
      law: "checked integers",
      history: { constructed: ONE_PAST_THE_LIMIT },
      corrupt: (trace) =>
        replaceAt(trace, "parsed", { units: Number.MAX_SAFE_INTEGER + 1 }),
    },
  ],
});

type UnknownCurrency = { name: string; code: string };

const unknownCurrencies: ReadonlyArray<UnknownCurrency> = UNKNOWN_CODES.map(
  (code) => ({ name: code === "" ? "an empty code" : code, code }),
);

const labelCase = (history: { name: string }) => history.name;

const parseUnderUnknownCurrency = (
  history: UnknownCurrency,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits("1", history.code)),
  );

const checkCurrencyRefused = checkParsed("validated currency");

oracleProperty({
  id: "money.parse.refuses-unknown-currencies",
  law: {
    statement:
      "For every currency code that the metadata table does not list, parsing refuses the amount whatever it is.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    limits:
      "A fixed list of unlisted codes, including excluded ISO units and names of object properties. The amount is always 1.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: { enumerated: unknownCurrencies },
  label: labelCase,
  model: owedRefusal,
  driver: parseUnderUnknownCurrency,
  check: checkCurrencyRefused,
  calibrations: [
    {
      name: "a parse that falls back to two decimals",
      law: "validated currency",
      history: { enumerated: 0 },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 100 }),
    },
  ],
});

type InvalidValue = {
  name: string;
  text: string;
  nonFinite?: "nan" | "up" | "down";
};

const invalidValues: ReadonlyArray<InvalidValue> = [
  { name: "an empty string", text: "" },
  { name: "words", text: "ten dollars" },
  { name: "exponent notation", text: "1e3" },
  { name: "a grouping separator", text: "1,000.00" },
  { name: "a currency sign", text: "$1.00" },
  { name: "a hexadecimal literal", text: "0x10" },
  { name: "two decimal points", text: "1.2.3" },
  { name: "two signs", text: "--1" },
  { name: "digits outside ASCII", text: "١٢٣" },
  { name: "a space inside the number", text: "1 000" },
  { name: "not a number", text: "", nonFinite: "nan" },
  { name: "positive infinity", text: "", nonFinite: "up" },
  { name: "negative infinity", text: "", nonFinite: "down" },
];

const NON_FINITE = {
  nan: Number.NaN,
  up: Number.POSITIVE_INFINITY,
  down: Number.NEGATIVE_INFINITY,
};

const parseInvalidValue = (
  history: InvalidValue,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() =>
      parseMoneyToMinorUnits(
        history.nonFinite ? NON_FINITE[history.nonFinite] : history.text,
        "USD",
      ),
    ),
  );

const checkValueRefused = checkParsed("valid values");

oracleProperty({
  id: "money.parse.refuses-invalid-values",
  law: {
    statement:
      "For every amount that is not a finite decimal number, parsing refuses it: a non-finite number, text with no digits, exponent notation, a grouping separator, a currency sign, another radix, a second decimal point or sign, digits outside ASCII, or a space inside the number.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits:
      "A fixed list of invalid forms, parsed as US dollars. A number with no digit on one side of its decimal point is not asserted: no accepted text decides it.",
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: { enumerated: invalidValues },
  label: labelCase,
  model: owedRefusal,
  driver: parseInvalidValue,
  check: checkValueRefused,
  calibrations: [
    {
      name: "a parse that reads exponent notation as a number",
      law: "valid values",
      history: { enumerated: "exponent notation" },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 100_000 }),
    },
  ],
});

type ProviderRules = { canonical: number; provider: number; multiple: number };

function tableRules(
  code: string,
  operation: StripeMoneyOperation,
): ProviderRules {
  const entry = CURRENCY_METADATA[code];
  if (entry === undefined) throw new Error(`no metadata for ${code}`);
  return operation === "charge"
    ? {
        canonical: entry.exponent,
        provider: entry.stripeChargeExponent,
        multiple: entry.stripeChargeMultiple,
      }
    : {
        canonical: entry.exponent,
        provider: entry.stripePayoutExponent,
        multiple: entry.stripePayoutMultiple,
      };
}

function sameValueAt(
  units: number,
  fromExponent: number,
  toExponent: number,
): bigint | null {
  if (!Number.isSafeInteger(units)) return null;
  const numerator = BigInt(units) * 10n ** BigInt(toExponent);
  const denominator = 10n ** BigInt(fromExponent);
  if (numerator % denominator !== 0n) return null;
  const amount = numerator / denominator;
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  return amount > limit || amount < -limit ? null : amount;
}

const unitsOrRefusal = (amount: bigint | null): Outcome =>
  amount === null ? REFUSED : { units: Number(amount) };

type ProviderAmount = {
  code: string;
  units: number;
  operation: StripeMoneyOperation;
};

const WIDER_PROVIDER_UNIT = "a currency the provider counts in smaller units";
const LAST_DIGIT_RULE = "an amount the provider's multiple forbids";
const PAYOUT = "a payout";
const FRACTION_OF_A_UNIT = "a fraction of a minor unit";
const TOO_LARGE_FOR_THE_PROVIDER = "an amount too large in provider units";
const ROUND_AMOUNT_PAST_THE_LIMIT = 90_071_992_547_410;

const conversionUnits = fc.oneof(
  {
    arbitrary: fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
    weight: 8,
  },
  {
    arbitrary: fc.constantFrom(
      0.5,
      1.5,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      -Number.MAX_SAFE_INTEGER - 1,
      ROUND_AMOUNT_PAST_THE_LIMIT,
    ),
    weight: 2,
  },
);

const providerAmounts: fc.Arbitrary<ProviderAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  units: conversionUnits,
  operation: fc.constantFrom<StripeMoneyOperation>("charge", "payout"),
});

function owedProviderAmount(plan: ProviderAmount): Outcome {
  const rules = tableRules(plan.code, plan.operation);
  const amount = sameValueAt(plan.units, rules.canonical, rules.provider);
  return amount !== null && amount % BigInt(rules.multiple) !== 0n
    ? REFUSED
    : unitsOrRefusal(amount);
}

function sendingStates(plan: ProviderAmount): Array<string> {
  const rules = tableRules(plan.code, plan.operation);
  const amount = sameValueAt(plan.units, rules.canonical, rules.provider);
  return [
    ...(rules.provider > rules.canonical ? [WIDER_PROVIDER_UNIT] : []),
    ...(amount !== null && amount % BigInt(rules.multiple) !== 0n
      ? [LAST_DIGIT_RULE]
      : []),
    ...(plan.operation === "payout" ? [PAYOUT] : []),
    ...(Number.isInteger(plan.units) ? [] : [FRACTION_OF_A_UNIT]),
    ...(Number.isSafeInteger(plan.units) && amount === null
      ? [TOO_LARGE_FOR_THE_PROVIDER]
      : []),
  ];
}

const sendToProvider = (
  plan: ProviderAmount,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "sent",
    outcomeOf(() => toStripeMinorUnits(plan.units, plan.code, plan.operation)),
  );

const checkSent = (
  _plan: ProviderAmount,
  trace: ReadonlyArray<Observation>,
  owed: Outcome,
) => differs("sent", "same value", seenAt(trace, "sent"), owed) ?? pass;

oracleProperty({
  id: "money.provider.sends-the-same-value",
  law: {
    statement:
      "For every supported currency, provider operation and count of minor units, the provider amount denotes the same money in the provider's unit and is a multiple the provider accepts; when no such safe integer exists, or the count is not a safe integer, the conversion refuses.",
    authority: [
      'docs/adr/0208-currency-aware-minor-units.md :: "Currency metadata supplies the exponent and provider-specific rules"',
      'docs/adr/0208-currency-aware-minor-units.md :: "Provider-specific amount constraints, including the three-decimal last-digit rule, remain distinct from the canonical currency value."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "The provider's exponent and multiple for each currency are read from the metadata table, which the ADR makes the authority; they are not checked against the provider's published list. An operation other than charge or payout is not generated: the type excludes it.",
  },
  owns: ["src/money/index.ts#toStripeMinorUnits"],
  histories: {
    arbitrary: providerAmounts,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      WIDER_PROVIDER_UNIT,
      LAST_DIGIT_RULE,
      PAYOUT,
      FRACTION_OF_A_UNIT,
      TOO_LARGE_FOR_THE_PROVIDER,
    ],
    constructed: [
      {
        name: WIDER_PROVIDER_UNIT,
        enters: [WIDER_PROVIDER_UNIT],
        build: (generated): ProviderAmount => ({
          code: "ISK",
          units: 1 + (Math.abs(Math.trunc(generated.units)) % 1_000_000),
          operation: "charge",
        }),
      },
      {
        name: LAST_DIGIT_RULE,
        enters: [LAST_DIGIT_RULE],
        build: (generated): ProviderAmount => ({
          code: "BHD",
          units: (Math.trunc(generated.units) % 1_000_000) * 10 + 5,
          operation: "charge",
        }),
      },
      {
        name: PAYOUT,
        enters: [PAYOUT],
        build: (generated): ProviderAmount => ({
          ...generated,
          operation: "payout",
        }),
      },
      {
        name: FRACTION_OF_A_UNIT,
        enters: [FRACTION_OF_A_UNIT],
        build: (generated): ProviderAmount => ({ ...generated, units: 1.5 }),
      },
      {
        name: TOO_LARGE_FOR_THE_PROVIDER,
        enters: [TOO_LARGE_FOR_THE_PROVIDER, WIDER_PROVIDER_UNIT],
        build: (): ProviderAmount => ({
          code: "ISK",
          units: ROUND_AMOUNT_PAST_THE_LIMIT,
          operation: "charge",
        }),
      },
    ],
  },
  model: owedProviderAmount,
  reached: sendingStates,
  driver: sendToProvider,
  check: checkSent,
  calibrations: [
    {
      name: "a conversion that ignores the provider's smaller unit",
      law: "same value",
      history: { constructed: WIDER_PROVIDER_UNIT },
      corrupt: (trace, plan) => replaceAt(trace, "sent", { units: plan.units }),
    },
    {
      name: "a conversion that sends an amount the multiple forbids",
      law: "same value",
      history: { constructed: LAST_DIGIT_RULE },
      corrupt: (trace, plan) => replaceAt(trace, "sent", { units: plan.units }),
    },
  ],
});

const UNSENDABLE_AMOUNT = "a provider amount its multiple forbids";
const WIDER_UNIT_READ = "an amount read from the provider's smaller unit";

function owedCanonicalAmount(plan: ProviderAmount): Outcome {
  const rules = tableRules(plan.code, plan.operation);
  if (!Number.isSafeInteger(plan.units)) return REFUSED;
  if (BigInt(plan.units) % BigInt(rules.multiple) !== 0n) return REFUSED;
  return unitsOrRefusal(
    sameValueAt(plan.units, rules.provider, rules.canonical),
  );
}

function readingStates(plan: ProviderAmount): Array<string> {
  const rules = tableRules(plan.code, plan.operation);
  return [
    ...(rules.provider > rules.canonical ? [WIDER_UNIT_READ] : []),
    ...(Number.isSafeInteger(plan.units) &&
    BigInt(plan.units) % BigInt(rules.multiple) !== 0n
      ? [UNSENDABLE_AMOUNT]
      : []),
    ...(plan.operation === "payout" ? [PAYOUT] : []),
    ...(Number.isInteger(plan.units) ? [] : [FRACTION_OF_A_UNIT]),
  ];
}

const readFromProvider = (
  plan: ProviderAmount,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "read",
    outcomeOf(() =>
      fromStripeMinorUnits(plan.units, plan.code, plan.operation),
    ),
  );

const checkRead = (
  _plan: ProviderAmount,
  trace: ReadonlyArray<Observation>,
  owed: Outcome,
) => differs("read", "same value", seenAt(trace, "read"), owed) ?? pass;

oracleProperty({
  id: "money.provider.reads-the-same-value",
  law: {
    statement:
      "For every supported currency, provider operation and provider amount, the minor units read back denote the same money; an amount the provider's multiple forbids, an amount that is not a safe integer, or one with no exact count of minor units is refused.",
    authority: [
      'docs/adr/0208-currency-aware-minor-units.md :: "Currency metadata supplies the exponent and provider-specific rules"',
      'docs/adr/0208-currency-aware-minor-units.md :: "Provider-specific amount constraints, including the three-decimal last-digit rule, remain distinct from the canonical currency value."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    ].join("\n"),
    limits:
      "The provider's exponent and multiple for each currency are read from the metadata table. An operation other than charge or payout is not generated: the type excludes it.",
  },
  owns: ["src/money/index.ts#fromStripeMinorUnits"],
  histories: {
    arbitrary: providerAmounts,
    runs: 100,
    fixedSeeds: [20261204],
    states: [WIDER_UNIT_READ, UNSENDABLE_AMOUNT, PAYOUT, FRACTION_OF_A_UNIT],
    constructed: [
      {
        name: WIDER_UNIT_READ,
        enters: [WIDER_UNIT_READ],
        build: (generated): ProviderAmount => ({
          code: "ISK",
          units:
            (1 + (Math.abs(Math.trunc(generated.units)) % 1_000_000)) * 100,
          operation: "charge",
        }),
      },
      {
        name: UNSENDABLE_AMOUNT,
        enters: [UNSENDABLE_AMOUNT, WIDER_UNIT_READ],
        build: (generated): ProviderAmount => ({
          code: "ISK",
          units: (Math.trunc(generated.units) % 1_000_000) * 100 + 50,
          operation: "charge",
        }),
      },
      {
        name: PAYOUT,
        enters: [PAYOUT],
        build: (generated): ProviderAmount => ({
          ...generated,
          operation: "payout",
        }),
      },
      {
        name: FRACTION_OF_A_UNIT,
        enters: [FRACTION_OF_A_UNIT],
        build: (generated): ProviderAmount => ({ ...generated, units: 0.5 }),
      },
    ],
  },
  model: owedCanonicalAmount,
  reached: readingStates,
  driver: readFromProvider,
  check: checkRead,
  calibrations: [
    {
      name: "a read that keeps the provider's smaller unit",
      law: "same value",
      history: { constructed: WIDER_UNIT_READ },
      corrupt: (trace, plan) => replaceAt(trace, "read", { units: plan.units }),
    },
    {
      name: "a read that accepts an amount the multiple forbids",
      law: "same value",
      history: { constructed: UNSENDABLE_AMOUNT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "read", { units: Math.trunc(plan.units / 100) }),
    },
  ],
});
