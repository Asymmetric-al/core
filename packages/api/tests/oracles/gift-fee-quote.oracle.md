# Gift fee quote

## What this oracle owns

`quoteGiftProcessingFee` in `src/donate/fee-policy.ts` quotes Guest Giving
processing costs. Each quote identifies the requested payment method and
estimates its fee on the charged amount. A donor who opts out pays the gift
alone. A donor who opts in pays a charge whose estimated fee can leave the gift.

## The contract at a glance

|      Gift in cents | Method | Cover  | Charge in cents | Estimated fee in cents |
| -----------------: | ------ | ------ | --------------: | ---------------------: |
|             10,000 | card   | on     |          10,330 |             329 or 330 |
|             10,000 | ACH    | off    |          10,000 |                     80 |
|             70,000 | ACH    | on     |          70,500 |                    500 |
| 1.0000000000000002 | any    | either |         refused |                      — |

## Where it is easy to get wrong

For a $100 gift by card, the fee on the gift alone is $3.20. Adding that fee
to the gift would yield $103.20. ADR-0118 identifies $103.30 as the already
grossed amount that checkout used to post. That sets the covered charge and
the $3.30 cover for this example. The exact estimate on the charge is 329.57
cents. The ADR leaves rounding of that estimate open.

ACH uses a different rate. At a $700 gift the $5 cap binds, so a covered
charge of $705 leaves the gift. At the upper end of the integer range,
adding the same 500 cents can make a charge unrepresentable as a safe integer.

## Laws

- `gift.fee-quote.estimates-the-published-rate` requires the requested method
  on the quote. The estimate is 2.9% of the charge plus 30 cents for card
  and wallet, or 0.8% capped at 500 cents for ACH, to either adjacent cent.
- `gift.fee-quote.charges-the-gift-without-cover` requires the returned gift
  and charge to match the submitted gift, with cover off.
- `gift.fee-quote.cover-nets-the-gift` requires a safe charge. Its excess
  over the submitted gift is the applied cover and must be an allowed estimate
  on the charge. The $100 card example fixes the charge at 10,330 cents.
- `gift.fee-quote.quotes-wallet-as-card` requires card and wallet to retain
  their own names and agree on charge, estimate and any applied cover, or
  both refuse the same request.
- `gift.fee-quote.refuses-uncounted-gifts` requires a refusal for each
  non-safe-integer gift under every typed method and cover choice.

ADR-0118 supplies the quote, rates, cover example and payment-method identity.
ADR-0208 supplies checked minor units for the first and third laws and exact
unit validation for the fifth.

## Model

- `PUBLISHED_RATES` expresses the ADR rates in thousandths. `allowedEstimates`
  computes the exact fee in BigInt arithmetic and gives both adjacent whole
  cents, or one value for an exact integer.
- `owedFor` supplies the gift, published rate and permission to refuse a
  possible overflow. If C is an allowed covered charge, C − gift < fee(C) + 1.
  This bounds C strictly below (gift + fixed + 1) / (1 − rate) and, for ACH,
  below gift + cap + 1. The model compares both bounds with the first unsafe
  integer. It checks the fee on the observed charge, which lets it judge
  gross-up independently of the production division.
- `owedSameAsCard` expresses the relation between two calls with identical
  gift and cover choice. `owedRefusal` predicts a deliberate refusal on every
  invalid gift. Neither model reads fee-policy output to set an expected rate,
  rounding rule or amount.

## Histories

- `quoteRequests` draws gift, method and cover choice. `giftRequests` draws the
  gift and method. `cardOrWalletRequests` draws the gift and cover choice for
  a pair of calls. The five gift bands include one cent, typical gifts, the
  ACH cap region, the full positive safe-integer range and the region near
  overflow. Fixed histories exercise all six method and cover combinations.
- `quoteRequestStates`, `giftWithoutCoverStates`, `coveredStates` and
  `cardOrWalletStates` identify the edges reached by the constructed histories.
  They include one cent, the $100 card example, ACH at its cap and beyond it,
  wallet, cover off, and overflow. `safeChargeEdges` constructs adjacent gifts
  for card and wallet (8,745,990,476,353,472 and the next cent) and for ACH
  (the largest safe integer less 500 and the next cent). The model checks the estimate and charge, or the refusal, with either
  cover choice at both gifts. It uses those inputs as witnesses
  without prescribing a rounding algorithm. The cap calibration uses gifts
  from 62,563 cents, where ignoring the cap always changes the estimate.
- `uncountedGifts` generates IEEE-754 numbers outside the safe integers.
  `uncountedGiftStates` distinguishes near-integer fractions on both sides of
  a positive whole cent, other fractions, unsafe integers of either sign,
  NaN and either infinity. Every run constructs each class. All nine original
  examples remain fixed histories. Every such gift is quoted six ways.

## Driver and check

`quoteRequest`, `quoteWithoutCover` and `quoteWithCover` call the public
quote once. `quoteCardAndWallet` observes a pair. `quoteUncountedGift` records
a separate checkpoint for each method and cover choice.

`checkEstimate` checks method identity, safe charge and published rate.
`checkChargeIsGift` checks an uncovered charge. `checkCoverNetsGift` checks
cover, charge safety, rate and the ADR example. `checkWalletAsCard` checks both
method names and compares the amounts. `checkUncountedRefused` requires a
deliberate refusal at all six checkpoints. The driver recognizes an instance
of the exported `GiftProcessingFeePolicyError` as a refusal and records any
other exception as a crash. Error names and messages do not identify refusals.

Calibrations keep the amount and method comparisons distinguishable. The
ACH-priced wallet retains its wallet tag, and a separate calibration changes
only its tag. The unsafe-charge calibration adds exactly 500 cents to an ACH
gift at the first overflowing charge, so its cap arithmetic still balances.
A one-cent-short covered $100 card quote balances under downward rounding
and fails the documented figure. Other calibrations exercise the fee on the
gift, the missing 30 cents, ACH charges and estimates past the cap, an ACH
quote named card, a refused one-cent gift, an uncovered gift charged extra,
and an invalid fraction that was rounded and quoted.

## Limits

- Apart from the $100 card example and wallet parity, allowed gross-ups
  include every safe charge that balances under either adjacent-cent estimate
  at the published rate. This includes the ACH cap transition. The reported
  estimate may differ from the applied cover.
- The exact 10,330-cent charge is a reading of ADR-0118, which names $103.30
  as the grossed total of a $100 card gift. A charge of 10,329 cents also
  nets $100 when its estimate is rounded down, and the rule applied to every
  other gift would allow it. The law holds the ADR's figure because it is
  the one charge the accepted text states. The change
  `guest-giving-gift-processing-fee-policy` states the same 10330 cents in a
  scenario; it is not accepted yet, so the law does not cite it. If the
  figure is ruled an illustration, this comparison and its calibration go
  and the general rule covers the example.
- With cover off, the cover field is unspecified. Where a possible covered
  charge would overflow, a policy refusal is allowed with either cover choice.
- Positive safe-integer gifts and non-safe-integer numbers are exercised.
  Zero, negative safe integers, untyped methods and non-USD schedules are
  outside the laws. The exported policy error is the driver's observation
  boundary. Neither ADR prescribes the error class, name or message.
- The quote receives explicit flags. Defaulting omitted flags in intake,
  persisting method identity in metadata, actual Stripe settlement, SQL bounds,
  the fee-cover line, currency normalization and
  metadata helpers are outside this function.
- Manual probe FWE is an `owner-question` (AL-2671). What is the smallest gift the quote must accept? ADR-0118 sets the rate and ADR-0208 sets the precision. Neither sets a minimum. The existing zero-cent example holds the current behavior.
- The gap ledger records three unreachable switch-default message mutations
  and the redundant equality case in the ACH cap comparison.
