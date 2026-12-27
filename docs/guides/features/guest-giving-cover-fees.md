# Guest Giving cover-fees

Donors can opt in to cover **estimated** Stripe processing costs on Guest
Giving checkout. Checkout is a thin adapter. Gift processing-fee policy lives
in Core (`packages/api/src/donate/fee-policy.ts`). Gift intake recomputes
charged cents and never trusts a client total.

This is not tenant processor-cost attribution (ADR-0060).

## Quote schedules (US estimates)

| Method        | Estimate          | Notes                                         |
| ------------- | ----------------- | --------------------------------------------- |
| Card / wallet | 2.9% + 30¢        | Card-not-present. Wallet uses the same quote. |
| ACH           | 0.8% capped at $5 | Cap binds near a $620 gift.                   |

These figures are estimates, not Stripe's eventual settlement fee. UI copy
must say “estimated processing costs” and must not claim that 100% of the gift
reaches the field.

## One-time guest checkout

For `POST /api/donate`, put the intended gift in `lines`. Each line has an
integer `amountCents` and exactly one of `fundId` or `missionaryId`. Alongside
the lines, send `coverFees` as a boolean and `paymentMethod: "card"`. Both
fields are required even when the donor declines cover. An omitted field or
a different method returns `400`. The [intake schema](../../../packages/api/src/donate/guest/intake-handler.ts)
also requires a request key, the anonymity choice and contact details.

For a $100 card gift, the lines total 10000 cents either way. With cover off,
Core charges 10000 cents. With cover on, Core computes an additional 330 cents
and charges 10330 cents. A client-supplied total or fee has no effect.

## Storage and retries

`begin_line_gift` records a positive fee cover on its own line. The payment
request stores the charge and metadata derived from the lines. A provider
retry reuses the original amount, parameters and provider idempotency key.

A donor retry with the same key and request returns the same gift. A different
request under that key returns `409` (`idempotency_key_reused`), including when
a rate change produces a different cover amount. The stored request stays
unchanged.

## Availability

The policy can quote ACH and wallet but checkout accepts only cards. Monthly
card gifts use the same quote in `packages/api/src/donate/guest/recurring-intake-handler.ts`.
Hosted giving remains closed. Staff do not apply this policy. The staff
`POST /api/donations` route was retired and `GET /api/donations` only reads gifts.

## Related

- [ADR-0118](../../adr/0118-gift-processing-fee-policy-lives-in-core.md)
- [Checkout request, payment and retry design](../../../openspec/changes/guest-giving-gift-processing-fee-policy/design.md#post-contract)
