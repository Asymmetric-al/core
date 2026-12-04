# Money units

## What this oracle owns

The promise that money keeps its exact count of minor units through parsing and
through conversion to and from the payment provider's representation. It owns
`parseMoneyToMinorUnits`, `toStripeMinorUnits` and `fromStripeMinorUnits` in
`src/money/index.ts`.

## The contract at a glance

```ts
parseMoneyToMinorUnits("12.34", "USD"); // → 1234
parseMoneyToMinorUnits("12", "JPY"); // → 12: no minor unit
parseMoneyToMinorUnits("1.2345", "BHD"); // → refused: a digit beyond the third decimal
parseMoneyToMinorUnits("1e3", "USD"); // → refused: not a plain decimal
toStripeMinorUnits(7, "ISK", "charge"); // → 700: the provider counts ISK in hundredths
toStripeMinorUnits(1235, "BHD", "charge"); // → refused: the provider takes multiples of 10
fromStripeMinorUnits(700, "ISK", "charge"); // → 7
```

## Where it is easy to get wrong

The obvious implementation multiplies by 100. `0.07 * 100` is
`7.000000000000001`, the yen has no hundredths and the dinar has thousandths,
so a blanket rule misstates money in every currency that is not two-decimal and
in some amounts of those that are. The second trap is the provider: Stripe
counts the Icelandic króna in hundredths although the currency has none, and it
takes three-decimal amounts only in multiples of ten. An amount can be exact in
Core's units and still be one the provider will not accept.

## Laws

- `money.parse.exact-units`: the exact decimal of a count parses back to that
  count, in every listed currency, up to the largest safe integer and below
  zero.
- `money.parse.reads-whole-numbers`: a whole number of major units given as a
  number becomes that many major units in minor units.
- `money.parse.refuses-finer-precision`: a non-zero digit beyond the
  currency's smallest unit is refused, never rounded.
- `money.parse.refuses-unsafe-magnitudes`: a count that is not a safe integer
  is refused.
- `money.parse.refuses-unknown-currencies`: a code the metadata table does not
  list is refused.
- `money.parse.refuses-invalid-values`: anything that is not a finite decimal
  number is refused.
- `money.provider.sends-the-same-value`: the provider amount denotes the same
  money and respects the provider's multiple, or the conversion refuses.
- `money.provider.reads-the-same-value`: the same, read back from a provider
  amount.

All eight rest on ADR-0208. When a law breaks, a caller holds a number that is
not the money the donor entered, or a provider amount that is not the money
Core recorded.

## Model

Every expected result is exact arithmetic on big integers and digit strings,
with no floating point and no call into the code under judgment.

- `planExactAmount` writes the decimal of a count by padding its digits
  (`exactDecimal`); `owedUnits` then owes the count it started from. The parser
  is judged against the number the text was built from, so the model never
  parses.
- `owedWholeUnits` multiplies the whole number by ten to the currency's
  exponent.
- `planFinerAmount` appends a non-zero digit, after up to three zeros, beyond
  the smallest unit; `planUnsafeAmount` writes a count past the safe-integer
  limit. `owedRefusal` owes a refusal for both, and for every unknown currency
  and invalid value.
- `owedProviderAmount` and `owedCanonicalAmount` state the conversion as one
  equation: the two amounts denote the same money when
  `amount × 10^from = units × 10^to`. They cross-multiply and require an exact
  division (`sameValueAt`), then apply the provider's multiple. Production
  instead scales by the difference of the exponents in one direction or the
  other.

The currency's exponent, the provider's exponent and the provider's multiple
are read from `CURRENCY_METADATA`. ADR-0208 makes that table the authority, so
the model trusts it and this oracle does not judge it.

## Histories

- `exactAmounts`, `wholeAmounts`, `finerAmounts` and `unsafeAmounts` draw a
  currency from the whole table and a count from the safe-integer range.
  `exactAmountStates`, `wholeAmountStates`, `finerAmountStates` and
  `unsafeAmountStates` report the edges each history reaches. Constructed
  histories reach each edge in every run: no units, the largest safe amount, a
  negative amount, a currency with no minor unit (JPY), with three decimals
  (BHD, KWD) and with four (CLF), one digit too fine, zeros and then a digit,
  and one unit past the limit on either side.
- `unknownCurrencies` and `invalidValues` are fixed lists, because the invalid
  forms are few and each is a different mistake: excluded ISO units, names of
  object properties, exponent notation, separators, signs, another radix,
  digits outside ASCII and the three non-finite numbers.
- `providerAmounts` draws a currency, an operation and a count that is usually
  an ordinary integer and sometimes a fraction or a count at the safe-integer
  limit. `sendingStates` and `readingStates` report the edges: a currency the
  provider counts in smaller units (ISK), an amount its multiple forbids, a
  payout, a fraction of a unit, and an amount that fits in Core's units and
  overflows in the provider's. That last one uses 90,071,992,547,410 krónur,
  whose provider amount is past the limit and still a multiple of 100; a
  larger odd count is refused by the multiple rule first and never reaches the
  overflow check.

## Driver and check

`parseExactAmount`, `parseWholeNumber`, `parseFinerAmount`,
`parseUnsafeAmount`, `parseUnderUnknownCurrency`, `parseInvalidValue`,
`sendToProvider` and `readFromProvider` each make one call and record either
the units returned or the name of the error thrown. A crash is therefore an
observation the check can reject, not a pass.

`checkExactUnits`, `checkWholeUnits`, `checkPrecisionRefused`,
`checkUnsafeRefused`, `checkCurrencyRefused`, `checkValueRefused`, `checkSent`
and `checkRead` compare that one observation with what the model owes. A
refusal must be a `MoneyError`; any other error is a violation.

Each law has a calibration that plants a plausible wrong answer and requires
the check to reject it: a parse one unit short, a dropped sign, a whole number
counted as minor units, silently dropped digits, the nearest float, a fallback
to two decimals, exponent notation read as a number, and a conversion that
ignores the provider's unit or its multiple.

## Limits

- The metadata table is trusted, not checked: not against ISO 4217 and not
  against the provider's published list.
- `formatMoney` and `assertTransactable` are not owned.
- A plus sign, surrounding spaces, extra zero digits beyond the smallest unit
  and a number with no digit on one side of its point are accepted or refused
  by the parser today with no accepted text deciding them; no law asserts
  either.
- A number with a fraction is not generated.
- The message of a refusal is not part of any law.
- Open gaps are in `money-units.oracle.gaps.json`: branches that only a currency absent
  from the table would reach, a guard the parameter type makes constant, a
  check that another check repeats, and two changes that alter work but no
  result.
