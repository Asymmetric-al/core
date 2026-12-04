# Gift fee quote

## What this oracle owns

The promise that a Guest Giving quote estimates the processing fee at the
published rate for its payment method, charges the gift alone without cover,
and grosses the charge up with cover so that the charge less its estimate is
the gift. It owns `quoteGiftProcessingFee` in `src/donate/fee-policy.ts`.

## The contract at a glance

```ts
quoteGiftProcessingFee({
  giftAmountCents: 10000,
  coverFees: true,
  paymentMethod: "card",
});
// → charged 10330, cover 330: the ADR's own figure, $100 becomes $103.30
// → estimate 329 or 330: 2.9% + 30¢ of 10330 is 329.57
quoteGiftProcessingFee({
  giftAmountCents: 10000,
  coverFees: false,
  paymentMethod: "ach",
});
// → charged 10000, estimate 80: 0.8% of the gift
quoteGiftProcessingFee({
  giftAmountCents: 70000,
  coverFees: true,
  paymentMethod: "ach",
});
// → charged 70500, estimate 500: the cap binds
quoteGiftProcessingFee({
  giftAmountCents: 1.5,
  coverFees: false,
  paymentMethod: "card",
});
// → refused: not a whole number of cents
```

## Where it is easy to get wrong

The fee is owed on the charge, not on the gift. A $100 card gift has a fee of
$3.20, but adding $3.20 does not cover it: the fee on $103.20 is $3.29. The
ADR's figure, $103.30, is the charge whose own fee leaves $100. The tired
versions are a cover equal to the fee on the gift (10320) and a gross-up that
forgets the fixed 30 cents (10299); both leave the ministry short. ACH adds a
second trap: past a charge of $625 the 0.8% is capped at $5, so the gross-up
stops being a division and becomes the gift plus 500 cents. The third is size:
the gross-up of a gift near the largest safe integer is not a safe integer,
and a quote must refuse rather than return a rounded float.

## Laws

- `gift.fee-quote.estimates-the-published-rate`: the estimate is the method's
  rate on the charge (2.9% plus 30 cents for card and wallet, 0.8% capped at 500
  cents for ACH), to a whole cent either way.
- `gift.fee-quote.charges-the-gift-without-cover`: without cover the charge is
  the gift.
- `gift.fee-quote.cover-nets-the-gift`: with cover, the charge less the gift is
  the cover, and it is an estimate the rate allows on that charge, so the
  charge less that estimate is the gift.
- `gift.fee-quote.quotes-wallet-as-card`: a wallet quote is the card quote
  under the wallet's name.
- `gift.fee-quote.refuses-uncounted-gifts`: a gift that is not a safe integer
  count of cents is refused.

All five rest on ADR-0118 (Accepted), and the first, third and fifth also on
ADR-0208's checked integer minor units. When a law breaks, a donor is charged a
different amount than the policy quotes, or the ministry receives less than the
gift the donor chose to cover.

## Model

The ADR fixes rates but no rounding rule, so every owed value is an allowed set
computed in exact integer arithmetic on big integers. Nothing is computed in
floating point and nothing is imported from the module but its payment-method
type.

- `PUBLISHED_RATES` writes the ADR's rates in thousandths: 29 per thousand plus
  30 cents for card and wallet, 8 per thousand capped at 500 cents for ACH.
  `allowedEstimates` takes a charge, computes the exact fee in thousandths of a
  cent and owes its floor and its ceiling, or the one value when it is whole.
- `owedFor` owes, for a gift and a method, the method's rate, the gift and
  whether a refusal is acceptable. A refusal is acceptable only when some charge
  the gross-up allows could pass the largest safe integer. From the relation
  alone, every allowed charge C has C − gift < fee(C) + 1, so C is below
  (gift + fixed + 1) / (1 − rate) and, with a cap, below gift + cap + 1; a refusal
  is accepted when both bounds pass the limit. This is not the production
  formula: production divides in floating point and rounds once.
- The gross-up is not modelled as a formula at all. The check states the
  relation the ADR names: the cover the quote reports, charge less gift, must be
  one of `allowedEstimates` of that same charge. So the model needs no closed
  form for the charge, and every charge that nets the gift under either rounding
  passes.
- `owedSameAsCard` owes the card quote for the wallet; the check compares the
  two observed quotes. `owedRefusal` owes the policy's refusal.

## Histories

- `quoteRequests` draws a gift, a method and the cover choice; `giftRequests`
  draws a gift and a method; `cardOrWalletRequests` draws a gift and the cover
  choice. Gifts come from five bands: under $10, the USD gift bounds, the ACH
  cap boundary (610 to 630 dollars), the whole safe-integer range, and the top
  400 trillion cents below the largest safe integer.
- `quoteRequestStates`, `giftWithoutCoverStates`, `coveredStates` and
  `cardOrWalletStates` report the edges each history reaches, and constructed
  histories reach each one in every run: the ADR's own $100 card figure, a
  one-cent gift, an ACH charge the cap binds, an ACH gift of exactly 62,000
  cents whose covered charge 62,500 sits on the cap, a wallet gift, a gift
  without cover, and a gift at the largest safe integer whose covered charge
  cannot be a safe integer.
- `uncountedGifts` is a fixed list, because each uncounted gift is a different
  mistake: fractions of a cent by every method, NaN, both infinities, one past
  the largest safe integer and two to the sixtieth.

## Driver and check

`quoteRequest`, `quoteWithoutCover`, `quoteWithCover` and `quoteUncountedGift`
make one call each and record the quote's figures, or the name of the error it
threw. `quoteCardAndWallet` makes the card and the wallet call for one gift and
records the pair as one observation. A crash is an observation the check can
reject, not a pass.

`checkEstimate`, `checkChargeIsGift`, `checkCoverNetsGift`,
`checkWalletAsCard` and `checkUncountedRefused` compare that observation with
what the model owes. A refusal must be a `GiftProcessingFeePolicyError`, and it
fails the first three laws unless the model accepts a refusal for that gift.

Each law has a calibration that plants a plausible wrong answer and requires
the check to reject it: an estimate on the gift rather than the charge, an ACH
estimate past the cap, a refused one-cent gift, a charge grossed up without
cover, a gross-up without the fixed 30 cents, a cover of the fee on the gift,
an ACH cover past the cap, a charge past the safe limit, a wallet quoted at the
ACH rate, and a fraction of a cent rounded and quoted.

## Limits

- Rounding: either whole cent next to the exact figure is accepted, and where
  two charges both net the gift either is accepted. The ADR fixes neither.
- The quote's estimate is judged against the rate on the charge, not required
  to equal its cover.
- A quote without cover reports a cover figure that no accepted text defines;
  it is not judged, and where that figure would pass the largest safe integer a
  refusal is accepted.
- A gift of zero or less is not generated and not asserted: no accepted text
  decides it.
- What Stripe settles, the SQL bounds on the fee cover, the fee-cover line and
  the intake handler are not judged. `resolveGiftIntakeCharge` and the
  metadata helpers in the same file are not owned.
- The message of a refusal is not part of any law.
- Open gaps are in `gift-fee-quote.oracle.gaps.json`: three default branches
  after an exhaustive switch that the types make unreachable, and an ACH cap
  comparison whose two forms return the same charge.
