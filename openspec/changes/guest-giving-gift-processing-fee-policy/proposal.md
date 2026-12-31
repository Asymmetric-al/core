# Guest Giving Gift processing-fee policy

> **Amended 25 December 2026 (#2988).** This change first described a dollar
> `amount`, optional `cover_fees` and `payment_method`, and a quote stored in
> `donation_saga_outbox.fee_extras` that a retry read. #2681 replaced all three.
> The fee rule is unchanged; the text now describes the line-based intake.
> `design.md` lists what was retired and what is still open.

## Why

Guest Giving checkout hardcoded Stripe card rates and could post a client-grossed
total as `amount`. Fee policy leaked into the UI while Gift intake already
created the gift. Checkout must stay a thin adapter; charged cents belong in
Core.

## What Changes

- Add a Core Gift processing-fee policy module that quotes estimated Stripe
  processing cost in integer cents by payment method (card/wallet: the
  organization's rate, 2.9% by default, + 30¢; ACH: 0.8% capped at $5).
- Let each organization decide whether donors pay the card processing fee, and
  set its card rate (amended 28 December 2026, #705).
- List the gift with its purpose, the card processing fee and the total at
  checkout before the donor pays (same amendment).
- Treat the gift lines of Guest Giving `POST /api/donate` as the donor-entered
  gift, in cents. Gift intake computes the cover amount from the lines,
  `coverFees` and `paymentMethod`, and never trusts a client total.
- Require `coverFees` and `paymentMethod` in every request. Neither has a
  default.
- Record the cover amount as its own fee-cover line, apart from the gift lines.
- Send a retry from the stored payment request, with the same amount and fee
  metadata. Refuse a reused key whose gift, fee choice or cover amount differs.
- Keep checkout as a thin adapter over that interface. Copy talks about
  estimated processing costs, never “100% reaches the field.”
- Do not change allocation-line conservation of a payment group's gross amount.
  Do not apply cover-fees to gifts that staff enter. Do not enable live ACH or
  wallet gifts.

## Impact

- Affected specs: `donation-lifecycle`
- Affected code: `packages/api/src/donate/fee-policy.ts`, Gift intake
  `packages/api/src/donate/guest/intake-handler.ts`, checkout adapter
  `apps/donor/app/(public)/(solid)/checkout/`
- Distinct from ADR-0060 tenant processor-cost attribution
