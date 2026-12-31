# Design: Guest Giving Gift processing-fee policy

## Context

Guest Giving checkout hardcoded Stripe card rates (`2.9% + 30¢`) and could post
a client-grossed total as `amount`. The UI owned fee policy while Gift intake
already created the gift. Two adapters (checkout + Gift intake) quoting
different numbers is the deletion-test signal: rates belong behind one Core
**module** whose **interface** is the test surface.

Tenant processor-cost attribution ([ADR-0060](../../../docs/adr/0060-processor-cost-attribution-policy.md))
is a different concern. This change is the donor cover-fees opt-in.

## Amendment, 25 December 2026

The first version reached `develop` in #1331 on 22 September 2026. #2681 then
replaced the intake under it. These parts are gone, so this change no longer
requires them:

- **The dollar `amount` with optional `cover_fees` and `payment_method`.** The
  intake takes `lines` in cents and requires `coverFees` and `paymentMethod`
  (`packages/api/src/donate/guest/intake-handler.ts`). No supported client leaves
  them out.
- **The stored quote that a retry read.** `begin_donation_saga`, the fee-aware
  claim and the other saga functions were dropped by
  `20261201030000_wp8b_contract.sql`. No code under `apps/` or `packages/*/src`
  reads or writes `donation_saga_outbox.fee_extras`. The column stays, and the
  same migration froze the old saga rows as history.
- **The staff write path `POST /api/donations`.** Only `GET` is left.

The first version is in this file's Git history. The contract section it used,
`5170e83fc2e201e1c064`, stays in `openspec/contracts/donation-lifecycle.md`
because an archived change cites it. It has no force without a current reference.

## Amendment, 28 December 2026

The product owner decided for AL-705 that checkout says plainly how much goes to
the project and how much is the card processing fee, and that the organization
decides whether donors pay that fee. ADR-0118 has the owner's words. These parts
of the design changed with it:

- **The rate and the start of the choice come from the organization.** The
  setting is one row in `public.tenant_fee_cover_config` for each organization
  and payment method, now only `card`. No row means the default: donors pay the
  fee unless they take it off, at 2.9%. `private.checkout_card_fee` holds that
  default and is the only reader of the table for checkout.
- **The database refuses a fee that the donor didn't see.** The formula stays in
  `fee-policy.ts` alone. The page sends the rate it showed (`cardRateBps`), the
  intake quotes at that rate, and for a new key `begin_line_gift` and
  `begin_recurring_gift` compare it with the present setting. `fee_changed`
  answers with the setting, and the page shows the new total. The alternative,
  quoting at the present rate whatever the page showed, would charge an amount
  the donor never saw.
- **A known key is not compared again,** so a retry after a change of the
  setting answers with the gift it began.
- **The upper limit of a fee in the intake functions** is 6% of the lines plus
  100 cents, up from 5%. At a rate of 5% the fee is 5.27% of the gift.
- **The page compares amounts before each confirmation.** The rate alone is not
  enough: a payment held in the tab, or one that another page started, can have
  another amount. One check covers a new payment, one taken up again and a held
  one.
- **An earlier payment with the other choice comes first.** The choice is part of
  what identifies a gift in the browser, so a changed setting would start a new
  gift next to one that may have been paid. The setting and the rate stay out of
  that identity. A saved payment without a rate is from before this amendment and
  counts as 2.9%.
- **A monthly gift that runs keeps its amount.** When its donor changes the
  amount, `private.queue_recurring_change` checks the fee at the organization's
  present rate. It had 2.9% written in. While donors don't pay the fee, it takes
  the lower of that fee and the one the gift has now. Another fee is refused as
  `recurring_fee_changed`, answered with `409`, and the page shows the new total.
  Taking the fee off a
  running gift isn't built: the provider request, the stored terms and the
  invoice check all expect the fee line of a gift that began with one.
- **`mandatory` is left out,** in the table's check too.

## Goals

- One Core Gift processing-fee policy module in integer cents.
- Checkout stays a thin **adapter**: no rates, no rounding of a fee.
- The gift lines of `POST /api/donate` are the donor-entered gift. Gift intake
  computes charged cents and never trusts a client total.
- PaymentIntent metadata carries the gift, the cover choice and the cover amount,
  and cannot override which gift or payment request it belongs to.
- Copy talks about estimated processing costs, never “100% reaches the field.”

## Non-goals

- Enable live ACH or wallet gifts.
- Make the fee required, or charge it without showing it.
- A setting for ACH or wallets.
- Apply cover-fees to gifts that staff enter.
- Specify monthly gifts. `add-recurring-giving` owns them. Their intake
  (`packages/api/src/donate/guest/recurring-intake-handler.ts`) calls the same
  quote for a card.
- Bump the repo Stripe API version pin.
- Reopen ADR-0060.

## Decisions

### Core module, two adapters (real seam)

`packages/api/src/donate/fee-policy.ts` is client-safe (no `next/server`).
Public **interface**:

- `quoteGiftProcessingFee({ giftAmountCents, coverFees, paymentMethod, cardRateBps })`

Checkout (`checkout-client.tsx`) and Gift intake
(`donate/guest/intake-handler.ts`) are the two **adapters** for a one-time gift.
One adapter would be a hypothetical seam; two make it real. The database command
that records the gift writes the PaymentIntent's fee metadata from the intake
lines, so this module has no metadata helper.

### Schedules

- Card and wallet: the organization's rate + 30¢, `2.9%` by default (US
  card-not-present estimate).
- ACH: US bank debit `0.8%` capped at `$5`. Gross-up is uncapped
  `charged ≈ gift / 0.992` until the cap binds (near a `$620` gift).
- Work in integer cents. Percent-plus-fixed:
  `chargedCents = round((giftCents + fixedCents) / (1 - percent))`.

### POST contract

Checkout posts `lines` with `amountCents`, `coverFees` and
`paymentMethod: "card"`. Gift intake adds up the lines, quotes the cover amount
when `coverFees` is true, and passes it to `begin_line_gift` as `p_fee_cover`. A
total or a fee in the body is ignored. A body without `coverFees` or
`paymentMethod`, or with a method other than `card`, gets `400`.

The donor's choice starts from the checkout link (`coverFees=1` or `=0`), and
without it from the organization's answer. Where the organization doesn't offer
the fee, a link cannot bring it back. That is a starting state on the page, not a
default of the request.

### Stored gift and payment request

`begin_line_gift` stores the gift lines, a separate fee-cover line when the cover
amount is above zero, and one payment request. The request holds the charged
amount and the metadata `gift_amount_cents`, `cover_fees`, `cover_amount_cents`
and `payment_method`, taken from the stored lines, next to the ids of the gift
and the request. No client value reaches those ids.

### Retries

The database keeps a payment request as it was created: its amount, parameters
and provider idempotency key cannot change. A resend uses that request, so a
retry cannot carry a different quote.

A donor's retry posts the same key. The command compares the whole request,
cover amount included, with the stored one. The same request answers with the
same gift; a different one gets `409` (`idempotency_key_reused`).

### Staff path

Cover-fees is a donor choice at checkout. No staff code calls the quote.

## Risks

- Estimated fee ≠ Stripe settlement. Copy must stay “estimated.”
- If the organization's rate changes between a donor's first try and a retry with
  the same key, the page sends the rate of the first try, and the retry answers
  with the stored gift.

## Open points

These need an owner's decision. This amendment does not settle them.

1. **Checkout's wording.** Settled on 28 December 2026: the label is “Add $3.30
   for the card processing fee”, with “An estimate of what it costs to process
   your card payment.” below it. ADR-0118's rule stands.
2. **Rounding.** ADR-0118 fixes only the $100 card example (10330 cents). The
   formula above is what the code does.
3. **The cover amount when the donor has not opted in.** The quote returns what
   the donor would add. No accepted text says so.
4. **Zero and negative gifts.** The quote refuses them. No accepted text says so
   for the quote.
5. **The error contract.** Refusals throw `GiftProcessingFeePolicyError`. No
   accepted text names it.
6. **Cover amount and estimate.** Whether the applied cover must equal the
   reported estimate is not decided.

Points 2 to 6 come from the oracle review recorded on #2988. The limits are in
`packages/api/tests/oracles/gift-fee-quote.oracle.md`.

## Verification

- `packages/api/tests/unit/donate-fee-policy.test.ts` and the `gift-fee-quote`
  oracle cover the quote.
- `tests/unit/packages/api/donate/guest-intake-handler.test.ts` covers the
  intake: a $100 card gift gives `p_fee_cover: 330`, client totals are ignored,
  no cover gives zero, and `ach` and `wallet` are refused before any call.
- `tests/unit/apps/donor/checkout-client.test.tsx` covers what checkout shows and
  posts.
- `tests/unit/acceptance/issue-2681/al705-fee-choice.realstack.acceptance.test.ts`,
  `al705-card-fee-setting.realstack.acceptance.test.ts` and
  `al705-running-monthly-fee.realstack.acceptance.test.ts` beside it cover the
  refusals, the setting and running monthly gifts on a real database.
- `tests/unit/packages/api/admin/card-fee-route.test.ts` and
  `tests/unit/apps/admin/app/settings/payments/card-fee.test.tsx` cover the
  staff setting.
- `bun run openspec:validate` and `bun run verify:openspec-deltas`.
