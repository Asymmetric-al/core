# Money units

## What this oracle owns

The parser and the two provider conversions in `src/money/index.ts` must preserve
the value of money at each public boundary. The oracle calls
`parseMoneyToMinorUnits`, `toStripeMinorUnits` and `fromStripeMinorUnits`
in-process. ADR-0208 makes `CURRENCY_METADATA` the authority for exponents and
provider multiples. The oracle trusts those data.

## The contract at a glance

| Call                                         | Allowed result     |
| -------------------------------------------- | ------------------ |
| `parseMoneyToMinorUnits("1.2", "USD")`       | 120                |
| `parseMoneyToMinorUnits("1.2300", "USD")`    | 123 or refusal     |
| `parseMoneyToMinorUnits("1.2310", "USD")`    | Refusal            |
| `parseMoneyToMinorUnits(1.25, "USD")`        | 125                |
| `parseMoneyToMinorUnits(1.125, "USD")`       | Refusal            |
| `parseMoneyToMinorUnits("1e3", "USD")`       | 100,000 or refusal |
| `toStripeMinorUnits(1, "MGA", "charge")`     | Refusal            |
| `fromStripeMinorUnits(700, "UGX", "charge")` | 7                  |

## Where it is easy to get wrong

One MGA minor unit is one hundredth of a provider unit. Sending it as zero loses
money. A hundred MGA minor units converts exactly to one provider unit. UGX
scales in the other direction. HUF and TWD use the same exponents for both
operations, but a one-unit charge is valid and a one-unit payout is refused.

The same distinction matters at the parser. The last digit of `"1.2310"` is
zero, but the earlier excess digit makes the amount impossible to represent in
USD. The number `1.125` is exactly nine eighths. Rounding it to cents changes
the input even though it arrived as a JavaScript number.

## Laws

- `money.parse.exact-units` recovers the signed safe count that generated a
  full-width canonical decimal.
- `money.parse.written-precision` preserves units when fewer or exactly as
  many places as the currency supports are written. Excess zeros allow either
  the same units or refusal.
- `money.parse.reads-whole-numbers` scales whole numeric major units within
  one billion of zero.
- `money.parse.reads-exact-fractional-numbers` counts a number whose fraction
  is an exact binary fraction at the currency's precision: 1.25 USD is 125.
- `money.parse.refuses-finer-precision` refuses a nonzero excess digit at any
  tested position and a numeric fraction provably between two minor units.
- `money.parse.refuses-unsafe-magnitudes` refuses amounts outside the
  safe-integer range, including the immediate neighbor on either side.
- `money.parse.refuses-unknown-currencies` refuses unlisted codes at text
  and numeric parse, and on both provider operations in both directions.
- `money.parse.refuses-invalid-values` refuses meaningless or nonfinite
  inputs. An alternative spelling with a numeric reading may be refused or
  produce exactly that reading in units.
- `money.provider.sends-the-same-value` requires a safe provider amount that
  denotes the same money and meets the operation's multiple, otherwise refusal.
- `money.provider.reads-the-same-value` requires an exact safe canonical count
  for an admissible provider amount, otherwise refusal.
- `money.provider.currency-table-round-trip` checks the parse, send and
  read checkpoints for each row and both operations, as well as each
  direction's response to a single unit.

## Model

`planExactAmount` and `exactDecimal` render a known count with its decimal point
in the position the table supplies. `owedUnits` retains the original count.
`planDecimalWidth` renders a signed coefficient at a chosen scale and can
append surplus zeros. `allowedWidthUnits` scales the original coefficient
with BigInt and allows refusal only for the surplus-width spelling.
`owedWholeUnits` scales a whole numeric input using BigInt.
`planFractionalAmount` adds halves, quarters, eighths or sixteenths to a whole
number, as far as the currency's exponent allows, so the number has an exact
binary value. `owedFractionalUnits` counts the whole part at ten to the
exponent and each binary part at five to the exponent, in BigInt.

`planFinerAmount` inserts a nonzero excess digit among zeros. It also forms an
odd integer divided by two to the power of one more than the currency exponent.
Scaling this binary fraction by ten to the currency exponent still leaves a
factor of two in the denominator. `planUnsafeAmount` works outward from the
safe integer boundary in BigInt. `owedRefusal` applies to these invalid amounts
and to unlisted codes. `allowedInputValues` gives each alternative spelling
its independently specified reading in USD cents as well as refusal.

`owedProviderAmount` and `owedCanonicalAmount` cross-multiply at the two
exponents and require exact division, a safe result and a provider amount that
satisfies the operation's multiple. `planCurrencyOperation` chooses seven times
the required multiple in **major** units so both published representations
exist. `owedTableJourney` counts that amount independently at the canonical
and provider scales, then applies the conversion models to a single unit in
each direction. This also detects pairs of inverse conversion errors that
would otherwise cancel on readback.

## Histories

- `exactAmounts` draws from every currency and the full safe-integer range.
  `exactAmountStates` covers zero, the safe maximum, negatives, and zero-,
  three- and four-decimal currencies. `wholeAmounts` draws whole numeric
  amounts. `wholeAmountStates` covers negatives and three-decimal currencies.
  `fractionalAmounts` draws a whole part up to one billion, a binary
  fraction and a sign across every currency that has a minor unit.
  `fractionalStates` covers negatives, three-decimal currencies and a
  fraction with no whole units. Its fixed history is numeric 1.25 USD.
- `decimalWidths` varies the coefficient and the number of fractional places
  from zero to three more than the table exponent. `widthStates` identifies a
  short nonzero fraction and surplus zero digits. `finerAmounts` varies the
  count, code, nonzero excess digit and up to three zeros on either side.
  `finerAmountStates` distinguishes the digit's position and currencies
  without a minor unit.
- `unsafeAmounts` draws text up to one million units beyond either safe
  limit. `unsafeAmountStates` requires each immediate neighbor and also
  counts the wider negative range.
- `unknownCurrencies` pairs ten absent codes with ordinary text and numeric
  amounts, including zero, and each direction of a charge or payout.
  `invalidValues` enumerates nonfinite numbers, meaningless strings and
  numeric spellings including exponent notation, grouping, a currency sign,
  hexadecimal and Arabic-Indic digits.
- `providerAmounts` draws ordinary integers, unsafe counts and fractions
  across the whole table and both operations. `sendingStates` distinguishes
  a representable coarser unit, a remainder at that scale, an operation's
  forbidden multiple, a fractional input, a payout and actual overflow on a
  conversion to finer units. `readingStates` covers the inverse scale, a
  forbidden multiple, a payout and a fractional input.
- `currencyOperations` enumerates every metadata row crossed with charge and
  payout. Each of the two operation histories visits all rows, checking the complete three-call journey and the
  one-unit neighbors, including the same inputs for HUF and TWD across
  operations. These histories run independently of random currency draws.

## Driver and check

`parseExactAmount`, `parseWholeNumber`, `parseFractionalNumber` and
`parseUnsafeAmount` observe one parse. `checkExactUnits`, `checkWholeUnits`,
`checkFractionalUnits` and `checkUnsafeRefused` compare it to the model. `parseFinerAmount` observes both the text and numeric parse, and
`checkPrecisionRefused` checks them separately. `parseWrittenWidth` and
`parseInvalidValue` each observe a parse. `checkWrittenWidth` and
`checkInputValue` accept only members of the model's allowed set.

`tryUnknownCurrency` calls the selected public boundary and `checkCurrencyRefused`
requires a refusal there. `sendToProvider` and `readFromProvider` observe
individual conversions for `checkSent` and `checkRead`. `runTableJourney`
feeds each successful return into the next call and observes the intermediate
values. `checkTableJourney` checks each checkpoint, including the two
independent one-unit conversions.

The drivers recognize a deliberate refusal by `instanceof MoneyError`, the same
test used by the fee-policy caller. Other exceptions are recorded as a distinct crash observation and fail the check.
Calibrations plant lost units, sign and scale errors, truncation, a refused
or truncated fractional number, invalid numeric returns, currency fallbacks
and wrong provider results. They also
require an incorrect value for an optional spelling to fail.

## Limits

- The metadata is trusted. ISO tables, live provider rules, database mirrors,
  settlement authority, formatting and transaction authorization are outside
  these checks.
- ADR-0208 does not settle the lexical grammar for numeric input. The listed
  alternative spellings and surplus zeros admit refusal or their exact units.
  Leading plus, surrounding spaces and a missing digit on one side of a decimal
  point are outside the generated inputs. Numeric probes, both the accepted fractions and the refused finer ones, use
  exactly representable binary fractions. Decimal interpretations of inexact
  binary floats, such as the number 19.99, are outside the properties; #2994
  asks what the parser owes for them.
- The unknown codes exclude Unicode spellings whose uppercase form becomes a
  supported code. The accepted text leaves normalization before lookup open.
- The number-returning API is checked within JavaScript's safe-integer range.
  The ADR names no universal numeric ceiling and specifies no exception class,
  name or message. The driver uses the class current callers recognize.
- The six remaining entries in `money-units.oracle.gaps.json` cover an
  untyped operation, identical charge/payout exponents, equal-exponent
  arithmetic, an early nonfinite guard and a repeated integer check.
