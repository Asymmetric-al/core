# ADR-0118: Gift processing-fee policy lives in Core, not checkout UI

**Status:** Accepted

## Context

Guest Giving checkout hardcoded Stripe processing rates (`STRIPE_FEE_PERCENT =
0.029`, `STRIPE_FEE_FIXED = 0.3`) and could post a client-grossed total as
`amount`. That made the UI the policy: Gift intake could not distinguish gift
from cover, ACH quotes were dishonest against a card-only formula, and a later
rate change required a checkout rewrite.

At the time of the decision, Gift intake owned saga creation and passed
charged cents to `begin_donation_saga` as `p_amount`. WP8 retired that path.
Checkout remains a thin adapter. Tenant processor-cost attribution
([ADR-0060](./0060-processor-cost-attribution-policy.md)) is a different
concern from the donor cover-fees opt-in; this decision does not reopen it.

## Decision

Gift processing-fee policy lives in Core at
`packages/api/src/donate/fee-policy.ts`:

- Quotes estimated Stripe processing cost in integer cents by payment method.
- Card and wallet use the published US card-not-present estimate (`2.9% + 30¢`).
- ACH uses US bank debit (`0.8%` capped at `$5`).
- Checkout is a thin adapter. It must not own rates or rounding.
- For Guest Giving, `POST /api/donate` requires gift lines in integer cents,
  a `coverFees` boolean and `paymentMethod: "card"`. Gift intake adds the lines
  and computes any cover itself. It ignores a client total.
- `begin_line_gift` records a positive cover as a separate line. Core derives
  the payment amount and metadata from the stored lines. A provider retry uses
  the original payment request, including its parameters and idempotency key.
  A donor retry with the same key but a different request, including a changed
  cover amount, returns `409`.
- No staff path applies cover-fees. The staff write path, `POST /api/donations`,
  is retired, and `packages/api/src/donations/index.ts` now serves reads only
  (amended 2026-12-22, see Amendments).
- Monthly checkout starts a monthly card gift, and its intake
  (`packages/api/src/donate/guest/recurring-intake-handler.ts`) computes the
  cover amount with this same quote (amended 2026-12-22, see Amendments). Live
  ACH and wallet confirm stay blocked; the adapter may still quote them.

## Consequences

- One module, two adapters: checkout UI and Gift intake share quotes. Rate
  changes happen in Core tests, not in React.
- Copy must describe estimated processing costs and must not claim that 100%
  of the gift reaches the field.
- With cover off, the donor pays the gift amount. With cover on, checkout
  still submits the gift alone. For a $100 card gift, it submits 10000 cents
  in gift lines and Core computes a charge of 10330 cents.
- `donations.amount` remains the charged amount. Allocation-line conservation
  of a payment group's gross amount is unchanged.

## Considered Options

- Keep rates in `checkout-client.tsx` — rejected: the adapter owned the
  policy; ACH quotes could not stay honest.
- Trust a client gross-up on `amount` — rejected: Gift intake must be the
  charge authority.
- Apply cover-fees in `packages/api/src/donations/index.ts` — rejected: staff
  already send charged cents.

## Related decisions

- [ADR-0060](./0060-processor-cost-attribution-policy.md) — tenant processor
  cost attribution (not this opt-in)

## Amendments

### 2026-12-22: Monthly gifts use the same fee quote

[Pull request #3275](https://github.com/Asymmetric-al/core/pull/3275), merged on
2026-12-17, built monthly card gifts
([AL-2685](https://github.com/Asymmetric-al/core/issues/2685)). Their intake
calls `quoteGiftProcessingFee` for a card and never trusts a browser total.
_(Dated history: the Decision originally said "Recurring checkout stays coerced
to one-time.")_ Built is not open: giving is not open to donors on any hosted
site.

### 2026-12-22: The staff write path is retired

[AL-2681](https://github.com/Asymmetric-al/core/issues/2681) removed
`POST /api/donations` on 2026-11-30; `GET /api/donations` stays. _(Dated history:
the Decision originally said "The staff donations path
(`packages/api/src/donations/index.ts`) does not apply cover-fees. Staff already
send charged cents.")_

### 2026-12-22: Checkout posts gift lines in cents

[AL-2681](https://github.com/Asymmetric-al/core/issues/2681) replaced the
single-amount request. Each gift line now carries `amountCents` and one fund or
one worker, and the request must state `coverFees` and `paymentMethod`. Checkout
quotes through `quoteGiftProcessingFee` itself. The fee rule is unchanged.
The [amended checkout design](../../openspec/changes/guest-giving-gift-processing-fee-policy/design.md#post-contract)
records the current request, storage and retry behavior (#3806).

#### Retired request, metadata and recovery rules

WP8 retired `checkout-donation.ts`, `begin_donation_saga` and `p_amount`.
The following text records the former contract, including the examples used
to check the quote. None of these request defaults or saga rules applies to
the current checkout.

- Checkout is a thin adapter (`checkout-donation.ts`).
- Guest Giving `POST /api/donate` `amount` is the donor-entered gift in
  dollars.
- `cover_fees` defaults to `false` and `payment_method` defaults to `card` so
  older clients that omit the flags still charge the posted amount as the gift.
- First-shot PaymentIntent metadata may carry the quote
  (`gift_amount_cents`, `cover_fees`, `payment_method`, `cover_amount_cents`,
  `estimated_fee_cents`) without overriding `donation_id`. Claim identity is
  merged last.
- Recovery and batch first-shot PaymentIntents MAY omit fee extras only for
  legacy or never-quoted rows (`fee_extras` empty `{}`). Newly quoted Guest
  Giving rows require stored extras, including `payment_method`, so recovery
  can bind card vs ACH. Charged cents in `p_amount` do not preserve method.
- Mixing a client-grossed `amount` with `cover_fees: true` would double
  gross-up. New checkout posts the gift (`100`), not `103.30`.
