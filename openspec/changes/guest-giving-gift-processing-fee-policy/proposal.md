# Guest Giving Gift processing-fee policy

## Why

Guest Giving checkout hardcoded Stripe card rates and could post a client-grossed
total as `amount`. Fee policy leaked into the UI while Gift intake already owned
saga creation. Checkout must stay a thin adapter; charged cents belong in Core.

## What Changes

- Add a Core Gift processing-fee policy module that quotes estimated Stripe
  processing cost in integer cents by payment method (card/wallet: 2.9% + 30¢;
  ACH: 0.8% capped at $5).
- Treat Guest Giving `POST /api/donate` `amount` as the donor-entered gift.
  Gift intake recomputes charged cents from `cover_fees` and `payment_method`
  and never trusts a client total.
- Keep checkout as a thin adapter over that interface. Copy talks about
  estimated processing costs, never “100% reaches the field.”
- Treat stored empty/legacy `{}` fee extras as absence, not as an immutable
  “no cover-fees” quote. HTTP donate replay with matching charged cents keeps
  those extras empty and preserves the original fee-related provider parameters. A provider
  request may already have succeeded before local completion failed; attaching
  the current quote would break its idempotent retry. A stored full quote that
  differs still `409`s.
- Do not rewrite allocation-line conservation of a payment group's gross
  amount. Do not apply cover-fees on the staff donations path. Do not enable
  live ACH/wallet confirm in checkout.

## Impact

- Affected specs: `donation-lifecycle`
- Affected code: `packages/api/src/donate/fee-policy.ts`, Gift intake
  `packages/api/src/donate/guest/intake-handler.ts`, checkout adapter
  `apps/donor/app/(public)/(solid)/checkout/`
- Distinct from ADR-0060 tenant processor-cost attribution
