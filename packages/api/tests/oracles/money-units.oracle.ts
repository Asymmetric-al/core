import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as fc from "fast-check";
import { z } from "zod";

import {
  CURRENCY_METADATA,
  MoneyError,
  fromStripeMinorUnits,
  parseMoneyToMinorUnits,
  toStripeMinorUnits,
} from "../../src/money";
import type { StripeMoneyOperation } from "../../src/money";

type Outcome = { units: number } | { refused: true };

type ObservedOutcome = Outcome | { crash: string };

const REFUSAL_LIMIT =
  " A refusal is observed as a thrown MoneyError instance, the class callers handle. Other exceptions are crashes. The ADR leaves the error type, name and message unspecified.";

const REFUSED: Outcome = { refused: true };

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

  if (entry === undefined) {
    throw new Error(`no metadata for ${code}`);
  }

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

function outcomeOf(run: () => number): ObservedOutcome {
  try {
    return { units: run() };
  } catch (error) {
    if (error instanceof MoneyError) {
      return REFUSED;
    }

    return { crash: error instanceof Error ? error.name : "non-error throw" };
  }
}

const seenAt = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

const replaceAt = (
  trace: readonly Observation[],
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

function exactAmountStates(plan: ExactPlan): string[] {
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
  (_plan: unknown, trace: readonly Observation[], owed: Outcome) =>
    differs("parsed", law, seenAt(trace, "parsed"), owed) ?? pass;

const checkExactUnits = checkParsed("exact units");

oracleProperty({
  id: "money.parse.exact-units",
  law: {
    statement:
      "For every supported currency and every safe-integer count of minor units, parsing the exact decimal of that count returns the count.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `Canonical full-width decimal strings only. The metadata supplies the exponent. Separate properties cover written widths and numeric inputs. The accepted parser grammar does not specify surrounding spaces or a leading plus.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: exactAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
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

const wholeAmountStates = (plan: WholeAmount): string[] => [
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
      "For every supported currency and every whole number of major units within one billion of zero given as a number, parsing returns that many major units counted in minor units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `This law covers whole numeric major units within one billion of zero. Numbers with a fraction the currency counts exactly belong to money.parse.reads-exact-fractional-numbers. The precision law exercises exactly representable binary fractions finer than the currency.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: wholeAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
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

type FractionalAmount = {
  code: string;
  whole: number;
  numerator: number;
  negative: boolean;
};

type FractionalPlan = FractionalAmount & { amount: number };

const NUMERIC_QUARTER = "numeric 1.25 USD";
const NEGATIVE_FRACTION = "a negative number with a fraction";
const FRACTION_IN_THREE_DECIMALS = "a fraction in a three-decimal currency";
const FRACTION_ALONE = "a fraction with no whole units";

const fractionalAmounts: fc.Arbitrary<FractionalAmount> = fc.record({
  code: fc.constantFrom(
    ...SUPPORTED_CODES.filter((code) => tableExponent(code) > 0),
  ),
  whole: fc.integer({ min: 0, max: 1_000_000_000 }),
  numerator: fc.integer({ min: 1, max: 15 }),
  negative: fc.boolean(),
});

function planFractionalAmount(amount: FractionalAmount): FractionalPlan {
  const parts = 2 ** tableExponent(amount.code);
  const numerator = 1 + ((amount.numerator - 1) % (parts - 1));

  return {
    ...amount,
    numerator,
    amount: (amount.negative ? -1 : 1) * (amount.whole + numerator / parts),
  };
}

function owedFractionalUnits(plan: FractionalPlan): Outcome {
  const exponent = BigInt(tableExponent(plan.code));

  const magnitude =
    BigInt(plan.whole) * 10n ** exponent +
    BigInt(plan.numerator) * 5n ** exponent;

  return { units: Number(plan.negative ? -magnitude : magnitude) };
}

const fractionalStates = (plan: FractionalPlan): string[] => [
  ...(plan.negative ? [NEGATIVE_FRACTION] : []),
  ...(tableExponent(plan.code) === 3 ? [FRACTION_IN_THREE_DECIMALS] : []),
  ...(plan.whole === 0 ? [FRACTION_ALONE] : []),
];

const parseFractionalNumber = (
  plan: FractionalPlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.amount, plan.code)),
  );

const checkFractionalUnits = checkParsed("exact units");

oracleProperty({
  id: "money.parse.reads-exact-fractional-numbers",
  law: {
    statement:
      "For every supported currency with a minor unit and every number of major units within one billion of zero whose fraction is a binary fraction the minor unit counts exactly, parsing returns that amount counted in minor units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `Each number is a whole part plus halves, quarters, eighths or sixteenths, as far as the currency's exponent allows, so it has an exact binary value and an exact count of minor units: 1.25 USD is 125. A number such as 19.99 has no exact binary value. The accepted text does not say what the parser owes for it (#2994), and it is outside this law.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: fractionalAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
    states: [NEGATIVE_FRACTION, FRACTION_IN_THREE_DECIMALS, FRACTION_ALONE],
    fixed: [
      {
        name: NUMERIC_QUARTER,
        history: { code: "USD", whole: 1, numerator: 1, negative: false },
      },
    ],
    constructed: [
      {
        name: NEGATIVE_FRACTION,
        enters: [NEGATIVE_FRACTION],
        build: (generated): FractionalAmount => ({
          ...generated,
          negative: true,
        }),
      },
      {
        name: FRACTION_IN_THREE_DECIMALS,
        enters: [FRACTION_IN_THREE_DECIMALS],
        build: (generated): FractionalAmount => ({ ...generated, code: "KWD" }),
      },
      {
        name: FRACTION_ALONE,
        enters: [FRACTION_ALONE],
        build: (generated): FractionalAmount => ({ ...generated, whole: 0 }),
      },
    ],
  },
  resolve: planFractionalAmount,
  model: owedFractionalUnits,
  reached: fractionalStates,
  driver: parseFractionalNumber,
  check: checkFractionalUnits,
  calibrations: [
    {
      name: "a parse that refuses every number with a fraction",
      law: "exact units",
      history: { fixed: NUMERIC_QUARTER },
      corrupt: (trace) => replaceAt(trace, "parsed", REFUSED),
    },
    {
      name: "a parse that drops the fraction of a number",
      law: "exact units",
      history: { constructed: FRACTION_ALONE },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 0 }),
    },
  ],
});

type FinerAmount = {
  code: string;
  units: number;
  zerosBefore: number;
  lastDigit: number;
  zerosAfter: number;
};

type FinerPlan = FinerAmount & { text: string; binaryFraction: number };

const ONE_DIGIT_TOO_FINE = "one digit beyond the smallest unit";
const FRACTION_OF_A_WHOLE_UNIT = "a fraction in a currency with no minor unit";
const ZEROS_THEN_A_DIGIT = "zeros and then a digit beyond the smallest unit";

const DIGIT_THEN_ZEROS = "a nonzero excess digit followed by zeros";

const finerAmounts: fc.Arbitrary<FinerAmount> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  units: fc.maxSafeInteger(),
  zerosBefore: fc.integer({ min: 0, max: 3 }),
  lastDigit: fc.integer({ min: 1, max: 9 }),
  zerosAfter: fc.integer({ min: 0, max: 3 }),
});

function planFinerAmount(amount: FinerAmount): FinerPlan {
  const exponent = tableExponent(amount.code);
  const exact = exactDecimal(BigInt(amount.units), exponent);
  const finer = `${"0".repeat(amount.zerosBefore)}${amount.lastDigit}${"0".repeat(amount.zerosAfter)}`;

  return {
    ...amount,
    binaryFraction: (2 * (amount.units % 1_000_000) + 1) / 2 ** (exponent + 1),
    text: exponent === 0 ? `${exact}.${finer}` : `${exact}${finer}`,
  };
}

const owedRefusal = (): Outcome => REFUSED;

function finerAmountStates(plan: FinerPlan): string[] {
  return [
    ...(plan.zerosBefore === 0 && plan.zerosAfter === 0
      ? [ONE_DIGIT_TOO_FINE]
      : []),
    ...(plan.zerosBefore > 0 ? [ZEROS_THEN_A_DIGIT] : []),
    ...(plan.zerosAfter > 0 ? [DIGIT_THEN_ZEROS] : []),
    ...(tableExponent(plan.code) === 0 ? [FRACTION_OF_A_WHOLE_UNIT] : []),
  ];
}

function parseFinerAmount(
  plan: FinerPlan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.text, plan.code)),
  );
  observe(
    "numeric",
    outcomeOf(() => parseMoneyToMinorUnits(plan.binaryFraction, plan.code)),
  );
}

function checkPrecisionRefused(
  _plan: FinerPlan,
  trace: readonly Observation[],
  owed: Outcome,
) {
  return (
    differs("parsed", "precision", seenAt(trace, "parsed"), owed) ??
    differs("numeric", "precision", seenAt(trace, "numeric"), owed) ??
    pass
  );
}

oracleProperty({
  id: "money.parse.refuses-finer-precision",
  law: {
    statement:
      "For every supported currency and every decimal that carries a non-zero digit beyond the currency's smallest unit, parsing refuses the amount and returns no units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `Text has one nonzero excess digit with up to three zeros on either side. Numeric inputs are exact dyadic fractions with one excess decimal place. Other binary approximations are outside this law.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: finerAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
    states: [
      ONE_DIGIT_TOO_FINE,
      ZEROS_THEN_A_DIGIT,
      DIGIT_THEN_ZEROS,
      FRACTION_OF_A_WHOLE_UNIT,
    ],
    fixed: [
      {
        name: "1.2310 USD",
        history: {
          code: "USD",
          units: 123,
          zerosBefore: 0,
          lastDigit: 1,
          zerosAfter: 1,
        },
      },
      {
        name: "numeric 1.125 USD",
        history: {
          code: "USD",
          units: 4,
          zerosBefore: 0,
          lastDigit: 1,
          zerosAfter: 1,
        },
      },
    ],
    constructed: [
      {
        name: ONE_DIGIT_TOO_FINE,
        enters: [ONE_DIGIT_TOO_FINE],
        build: (generated): FinerAmount => ({
          ...generated,
          zerosBefore: 0,
          zerosAfter: 0,
        }),
      },
      {
        name: ZEROS_THEN_A_DIGIT,
        enters: [ZEROS_THEN_A_DIGIT],
        build: (generated): FinerAmount => ({ ...generated, zerosBefore: 3 }),
      },
      {
        name: DIGIT_THEN_ZEROS,
        enters: [DIGIT_THEN_ZEROS],
        build: (generated): FinerAmount => ({ ...generated, zerosAfter: 2 }),
      },
      {
        name: FRACTION_OF_A_WHOLE_UNIT,
        enters: [FRACTION_OF_A_WHOLE_UNIT, ONE_DIGIT_TOO_FINE],
        build: (generated): FinerAmount => ({
          ...generated,
          code: "JPY",
          zerosBefore: 0,
          zerosAfter: 0,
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
    {
      name: "numeric excess precision rounded to a cent",
      law: "precision",
      history: { fixed: "numeric 1.125 USD" },
      corrupt: (trace) => replaceAt(trace, "numeric", { units: 113 }),
    },
  ],
});

type UnsafeAmount = { code: string; beyond: number; negative: boolean };

type UnsafePlan = UnsafeAmount & { text: string };

const ONE_PAST_THE_LIMIT = "one unit past the largest safe amount";
const PAST_THE_NEGATIVE_LIMIT = "past the most negative safe amount";

const ONE_BELOW_THE_LIMIT = "one unit below the most negative safe amount";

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

const unsafeAmountStates = (plan: UnsafePlan): string[] => [
  ...(plan.beyond === 1 && !plan.negative ? [ONE_PAST_THE_LIMIT] : []),
  ...(plan.negative ? [PAST_THE_NEGATIVE_LIMIT] : []),
  ...(plan.negative && plan.beyond === 1 ? [ONE_BELOW_THE_LIMIT] : []),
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
    limits: `Counts up to one million units past the safe-integer limit on either side.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: unsafeAmounts,
    runs: 50,
    fixedSeeds: [20_261_204],
    states: [ONE_PAST_THE_LIMIT, PAST_THE_NEGATIVE_LIMIT, ONE_BELOW_THE_LIMIT],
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
        name: ONE_BELOW_THE_LIMIT,
        enters: [ONE_BELOW_THE_LIMIT, PAST_THE_NEGATIVE_LIMIT],
        build: (generated): UnsafeAmount => ({
          ...generated,
          beyond: 1,
          negative: true,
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
    {
      name: "one unchecked unit below the negative limit",
      law: "checked integers",
      history: { constructed: ONE_BELOW_THE_LIMIT },
      corrupt: (trace) =>
        replaceAt(trace, "parsed", { units: Number.MIN_SAFE_INTEGER - 1 }),
    },
  ],
});

type CurrencyCall =
  | { entry: "parse"; amount: number | string }
  | { entry: "send" | "read"; amount: number; operation: StripeMoneyOperation };

const OPERATIONS: readonly StripeMoneyOperation[] = ["charge", "payout"];

const currencyCalls: readonly CurrencyCall[] = [
  { entry: "parse", amount: "1" },
  { entry: "parse", amount: "-1.25" },
  { entry: "parse", amount: 2 },
  { entry: "parse", amount: 0 },
  { entry: "parse", amount: 1.25 },
  ...OPERATIONS.flatMap((operation): CurrencyCall[] => [
    { entry: "send", amount: 123, operation },
    { entry: "read", amount: 123, operation },
  ]),
];

const amountKind = (amount: number | string) =>
  z.string().safeParse(amount).success ? "string" : "number";

type UnknownCurrency = { name: string; code: string; call: CurrencyCall };

const unknownCurrencies: readonly UnknownCurrency[] = UNKNOWN_CODES.flatMap(
  (code) =>
    currencyCalls.map((call) => ({
      name: `${code || "(empty)"} ${call.entry} ${call.entry === "parse" ? amountKind(call.amount) : call.operation} ${call.amount}`,
      code,
      call,
    })),
);

const labelCase = (history: { name: string }) => history.name;

function tryUnknownCurrency(
  { code, call }: UnknownCurrency,
  observe: (checkpoint: string, value: unknown) => void,
) {
  observe(
    "currency",
    outcomeOf(() => {
      if (call.entry === "parse") {
        return parseMoneyToMinorUnits(call.amount, code);
      }

      if (call.entry === "send") {
        return toStripeMinorUnits(call.amount, code, call.operation);
      }

      return fromStripeMinorUnits(call.amount, code, call.operation);
    }),
  );
}

function checkCurrencyRefused(
  _plan: UnknownCurrency,
  trace: readonly Observation[],
  owed: Outcome,
) {
  return (
    differs(
      "currency",
      "validated currency",
      seenAt(trace, "currency"),
      owed,
    ) ?? pass
  );
}

oracleProperty({
  id: "money.parse.refuses-unknown-currencies",
  law: {
    statement:
      "For every unknown currency, parsing an amount and converting charge or payout units in either direction refuse the input.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Represent money as checked integer minor units plus a validated ISO-4217 currency code"',
    limits: `Ten unlisted codes, with text and numeric amounts and both provider operations. The grammar for normalizing currency codes, including Unicode aliases that fold into listed codes, is undecided.${
      REFUSAL_LIMIT
    }`,
  },
  owns: [
    "src/money/index.ts#parseMoneyToMinorUnits",
    "src/money/index.ts#toStripeMinorUnits",
    "src/money/index.ts#fromStripeMinorUnits",
  ],
  histories: { enumerated: unknownCurrencies },
  label: labelCase,
  model: owedRefusal,
  driver: tryUnknownCurrency,
  check: checkCurrencyRefused,
  calibrations: [
    {
      name: "a parse that falls back to two decimals",
      law: "validated currency",
      history: { enumerated: "ZZZ parse string 1" },
      corrupt: (trace) => replaceAt(trace, "currency", { units: 100 }),
    },
    {
      name: "a provider read that falls back to USD",
      law: "validated currency",
      history: { enumerated: "ZZZ read payout 123" },
      corrupt: (trace) => replaceAt(trace, "currency", { units: 123 }),
    },
  ],
});

type InvalidValue = {
  name: string;
  text: string;
  exactUnits?: number;
  nonFinite?: "nan" | "up" | "down";
};

const invalidValues: readonly InvalidValue[] = [
  { name: "an empty string", text: "" },
  { name: "words", text: "ten dollars" },
  { name: "exponent notation", text: "1e3", exactUnits: 100_000 },
  { name: "a grouping separator", text: "1,000.00", exactUnits: 100_000 },
  { name: "a currency sign", text: "$1.00", exactUnits: 100 },
  { name: "a hexadecimal literal", text: "0x10", exactUnits: 1600 },
  { name: "two decimal points", text: "1.2.3" },
  { name: "two signs", text: "--1" },
  { name: "digits outside ASCII", text: "١٢٣", exactUnits: 12_300 },
  { name: "a space inside the number", text: "1 000", exactUnits: 100_000 },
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

type ParseChoices = readonly Outcome[];

function checkParseChoices(
  law: string,
  trace: readonly Observation[],
  allowed: ParseChoices,
) {
  const actual = seenAt(trace, "parsed");

  if (allowed.some((choice) => !differs("parsed", law, actual, choice))) {
    return pass;
  }

  return violation("parsed", "parse result outside the allowed outcomes", law, {
    actual,
    expected: allowed,
  });
}

function allowedInputValues(plan: InvalidValue): ParseChoices {
  return plan.exactUnits === undefined
    ? [REFUSED]
    : [REFUSED, { units: plan.exactUnits }];
}

function checkInputValue(
  _plan: InvalidValue,
  trace: readonly Observation[],
  allowed: ParseChoices,
) {
  return checkParseChoices("valid values", trace, allowed);
}

oracleProperty({
  id: "money.parse.refuses-invalid-values",
  law: {
    statement:
      "For every nonfinite number or text with no numeric amount, parsing refuses the input. For every alternative spelling with a numeric reading, parsing either refuses it or returns its exact units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `This USD corpus distinguishes meaningless inputs from alternative numeric spellings. The ADR specifies no complete input grammar.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: { enumerated: invalidValues },
  label: labelCase,
  model: allowedInputValues,
  driver: parseInvalidValue,
  check: checkInputValue,
  calibrations: [
    {
      name: "a parse that treats a nonfinite number as zero",
      law: "valid values",
      history: { enumerated: "positive infinity" },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 0 }),
    },
    {
      name: "an exponent parsed at the wrong scale",
      law: "valid values",
      history: { enumerated: "exponent notation" },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 1000 }),
    },
  ],
});

type DecimalWidth = { code: string; coefficient: number; offset: number };

const decimalWidths: fc.Arbitrary<DecimalWidth> = fc.record({
  code: fc.constantFrom(...SUPPORTED_CODES),
  coefficient: fc.integer({ min: -1_000_000, max: 1_000_000 }),
  offset: fc.integer({ min: -4, max: 3 }),
});

function planDecimalWidth({ code, coefficient, offset }: DecimalWidth) {
  const exponent = tableExponent(code);
  const places = Math.max(0, exponent + Math.min(offset, 0));
  const extra = Math.max(offset, 0);
  const decimal = exactDecimal(BigInt(coefficient), places);
  const suffix = extra > 0 && places === 0 ? "." : "";

  return {
    code,
    coefficient,
    exponent,
    places,
    extra,
    text: decimal + suffix + "0".repeat(extra),
  };
}

type WrittenDecimal = ReturnType<typeof planDecimalWidth>;

function allowedWidthUnits(plan: WrittenDecimal): ParseChoices {
  const units = Number(
    BigInt(plan.coefficient) * 10n ** BigInt(plan.exponent - plan.places),
  );

  return plan.extra ? [REFUSED, { units }] : [{ units }];
}

const SHORT_FRACTION = "a nonzero fractional digit at less than full width";
const SURPLUS_ZEROS = "only zero digits beyond the currency precision";

function widthStates(plan: WrittenDecimal): string[] {
  return [
    ...(plan.places > 0 &&
    plan.places < plan.exponent &&
    plan.coefficient % 10 !== 0
      ? [SHORT_FRACTION]
      : []),
    ...(plan.extra > 0 ? [SURPLUS_ZEROS] : []),
  ];
}

function parseWrittenWidth(
  plan: WrittenDecimal,
  observe: (checkpoint: string, value: unknown) => void,
) {
  observe(
    "parsed",
    outcomeOf(() => parseMoneyToMinorUnits(plan.text, plan.code)),
  );
}

function checkWrittenWidth(
  _plan: WrittenDecimal,
  trace: readonly Observation[],
  allowed: ParseChoices,
) {
  return checkParseChoices("written precision", trace, allowed);
}

oracleProperty({
  id: "money.parse.written-precision",
  law: {
    statement:
      "For every supported currency, ordinary decimals written within its supported precision keep their exact units. A spelling with surplus zero digits may be refused or return those same units.",
    authority:
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
    limits: `Signed coefficients up to one million in magnitude and up to three surplus zeros. The ADR does not settle whether lexically excessive zero precision is valid.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#parseMoneyToMinorUnits"],
  histories: {
    arbitrary: decimalWidths,
    runs: 100,
    fixedSeeds: [20_261_204],
    states: [SHORT_FRACTION, SURPLUS_ZEROS],
    constructed: [
      {
        name: SHORT_FRACTION,
        enters: [SHORT_FRACTION],
        build: (base): DecimalWidth => ({
          ...base,
          code: "USD",
          coefficient: (base.coefficient % 10_000) * 10 + 2,
          offset: -1,
        }),
      },
      {
        name: SURPLUS_ZEROS,
        enters: [SURPLUS_ZEROS],
        build: (base): DecimalWidth => ({ ...base, offset: 2 }),
      },
    ],
    fixed: [
      {
        name: "1.2 USD",
        history: { code: "USD", coefficient: 12, offset: -1 },
      },
    ],
  },
  resolve: planDecimalWidth,
  model: allowedWidthUnits,
  reached: widthStates,
  driver: parseWrittenWidth,
  check: checkWrittenWidth,
  calibrations: [
    {
      name: "a short fraction padded on the left",
      law: "written precision",
      history: { fixed: "1.2 USD" },
      corrupt: (trace) => replaceAt(trace, "parsed", { units: 102 }),
    },
    {
      name: "surplus zeros counted as one more unit",
      law: "written precision",
      history: { constructed: SURPLUS_ZEROS },
      corrupt: (trace, plan) =>
        replaceAt(trace, "parsed", { units: plan.coefficient + 1 }),
    },
  ],
});

type ProviderRules = { canonical: number; provider: number; multiple: number };

function tableRules(
  code: string,
  operation: StripeMoneyOperation,
): ProviderRules {
  const entry = CURRENCY_METADATA[code];

  if (entry === undefined) {
    throw new Error(`no metadata for ${code}`);
  }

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
  if (!Number.isSafeInteger(units)) {
    return null;
  }

  const numerator = BigInt(units) * 10n ** BigInt(toExponent);
  const denominator = 10n ** BigInt(fromExponent);

  if (numerator % denominator !== 0n) {
    return null;
  }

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
const INEXACT_COARSER_UNIT = "an amount between two coarser provider units";

const EXACT_COARSER_UNIT =
  "an amount exactly divisible into coarser provider units";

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

function sendingStates(plan: ProviderAmount): string[] {
  const rules = tableRules(plan.code, plan.operation);
  const amount = sameValueAt(plan.units, rules.canonical, rules.provider);

  return [
    ...(rules.provider > rules.canonical ? [WIDER_PROVIDER_UNIT] : []),
    ...(amount !== null && amount % BigInt(rules.multiple) !== 0n
      ? [LAST_DIGIT_RULE]
      : []),
    ...(plan.operation === "payout" ? [PAYOUT] : []),
    ...(Number.isInteger(plan.units) ? [] : [FRACTION_OF_A_UNIT]),
    ...(Number.isSafeInteger(plan.units) && rules.provider < rules.canonical
      ? [amount === null ? INEXACT_COARSER_UNIT : EXACT_COARSER_UNIT]
      : []),
    ...(Number.isSafeInteger(plan.units) &&
    rules.provider > rules.canonical &&
    amount === null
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
  trace: readonly Observation[],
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
    limits: `The provider's exponent and multiple for each currency are read from the metadata table, which the ADR makes the authority; they are not checked against the provider's published list. An operation other than charge or payout is not generated: the type excludes it.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#toStripeMinorUnits"],
  histories: {
    arbitrary: providerAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
    states: [
      WIDER_PROVIDER_UNIT,
      LAST_DIGIT_RULE,
      PAYOUT,
      FRACTION_OF_A_UNIT,
      TOO_LARGE_FOR_THE_PROVIDER,
      EXACT_COARSER_UNIT,
      INEXACT_COARSER_UNIT,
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
        name: EXACT_COARSER_UNIT,
        enters: [EXACT_COARSER_UNIT],
        build: (base): ProviderAmount => ({
          code: "MGA",
          units: Math.trunc(base.units % 1_000_000) * 100,
          operation: base.operation,
        }),
      },
      {
        name: INEXACT_COARSER_UNIT,
        enters: [INEXACT_COARSER_UNIT],
        build: (base): ProviderAmount => ({
          code: "MGA",
          units: Math.trunc(base.units % 1_000_000) * 100 + 1,
          operation: base.operation,
        }),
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
    {
      name: "a coarser provider unit silently truncated",
      law: "same value",
      history: { constructed: INEXACT_COARSER_UNIT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "sent", { units: Math.trunc(plan.units / 100) }),
    },
  ],
});

const UNSENDABLE_AMOUNT = "a provider amount its multiple forbids";
const WIDER_UNIT_READ = "an amount read from the provider's smaller unit";

function owedCanonicalAmount(plan: ProviderAmount): Outcome {
  const rules = tableRules(plan.code, plan.operation);

  if (!Number.isSafeInteger(plan.units)) {
    return REFUSED;
  }

  if (BigInt(plan.units) % BigInt(rules.multiple) !== 0n) {
    return REFUSED;
  }

  return unitsOrRefusal(
    sameValueAt(plan.units, rules.provider, rules.canonical),
  );
}

function readingStates(plan: ProviderAmount): string[] {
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
  trace: readonly Observation[],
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
    limits: `The provider's exponent and multiple for each currency are read from the metadata table. An operation other than charge or payout is not generated: the type excludes it.${
      REFUSAL_LIMIT
    }`,
  },
  owns: ["src/money/index.ts#fromStripeMinorUnits"],
  histories: {
    arbitrary: providerAmounts,
    runs: 100,
    fixedSeeds: [20_261_204],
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

const currencyOperations = OPERATIONS.map((operation) => ({
  name: operation,
  operation,
}));

function planCurrencyOperation({
  operation,
}: {
  operation: StripeMoneyOperation;
}) {
  return SUPPORTED_CODES.map((code) => ({
    code,
    operation,
    major: 7 * tableRules(code, operation).multiple,
  }));
}

type TablePlan = ReturnType<typeof planCurrencyOperation>;

function owedTableJourney(plan: TablePlan) {
  const expected = new Map<string, Outcome>();

  for (const { code, operation, major } of plan) {
    const rules = tableRules(code, operation);
    const units = Number(BigInt(major) * 10n ** BigInt(rules.canonical));
    const providerUnits = Number(BigInt(major) * 10n ** BigInt(rules.provider));
    const oneUnit = { code, operation, units: 1 };
    expected.set(`${code} parsed`, { units });
    expected.set(`${code} sent`, { units: providerUnits });
    expected.set(`${code} read`, { units });
    expected.set(`${code} one sent`, owedProviderAmount(oneUnit));
    expected.set(`${code} one read`, owedCanonicalAmount(oneUnit));
  }

  return expected;
}

function runTableJourney(
  plan: TablePlan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  for (const { code, operation, major } of plan) {
    const parsed = outcomeOf(() => parseMoneyToMinorUnits(String(major), code));
    observe(`${code} parsed`, parsed);

    if ("units" in parsed) {
      const sent = outcomeOf(() =>
        toStripeMinorUnits(parsed.units, code, operation),
      );

      observe(`${code} sent`, sent);

      if ("units" in sent) {
        observe(
          `${code} read`,
          outcomeOf(() => fromStripeMinorUnits(sent.units, code, operation)),
        );
      }
    }

    observe(
      `${code} one sent`,
      outcomeOf(() => toStripeMinorUnits(1, code, operation)),
    );
    observe(
      `${code} one read`,
      outcomeOf(() => fromStripeMinorUnits(1, code, operation)),
    );
  }
}

function checkTableJourney(
  _plan: TablePlan,
  trace: readonly Observation[],
  expected: ReadonlyMap<string, Outcome>,
) {
  const observed = new Map(
    trace.map(({ checkpoint, value }) => [checkpoint, value]),
  );

  for (const [checkpoint, owed] of expected) {
    const difference = differs(
      checkpoint,
      "currency table units",
      observed.get(checkpoint),
      owed,
    );

    if (difference) {
      return difference;
    }
  }

  return pass;
}

oracleProperty({
  id: "money.provider.currency-table-round-trip",
  law: {
    statement:
      "For every listed currency and operation, a representable major-unit amount parses, is sent at the provider's scale and reads back to the original units. A single unit in either direction is converted exactly or refused according to the same row.",
    authority: [
      'docs/adr/0208-currency-aware-minor-units.md :: "Parsing must preserve exact units and reject invalid precision or values rather than silently round or store floating major units."',
      'docs/adr/0208-currency-aware-minor-units.md :: "Currency metadata supplies the exponent and provider-specific rules"',
      'docs/adr/0208-currency-aware-minor-units.md :: "Currency correctness and lossless provider round-trips remain qualification work for the owning implementation and any later currency launch."',
    ].join("\n"),
    limits: `Enumerates the authoritative metadata for charges and payouts in-process. One small representable amount and one single-unit probe per direction are checked for each pair. Provider qualification and settlement authorization are separate.${
      REFUSAL_LIMIT
    }`,
  },
  owns: [
    "src/money/index.ts#parseMoneyToMinorUnits",
    "src/money/index.ts#toStripeMinorUnits",
    "src/money/index.ts#fromStripeMinorUnits",
  ],
  histories: { enumerated: currencyOperations },
  label: labelCase,
  resolve: planCurrencyOperation,
  model: owedTableJourney,
  driver: runTableJourney,
  check: checkTableJourney,
  calibrations: [
    {
      name: "a UGX read that loses the amount",
      law: "currency table units",
      history: { enumerated: "payout" },
      corrupt: (trace) => replaceAt(trace, "UGX read", { units: 0 }),
    },
    {
      name: "a HUF charge refused under payout rules",
      law: "currency table units",
      history: { enumerated: "charge" },
      corrupt: (trace) => replaceAt(trace, "HUF one sent", REFUSED),
    },
  ],
});
