# Design: Guest Giving Gift processing-fee policy

## Context

Guest Giving checkout hardcoded Stripe card rates (`2.9% + 30¢`) and could post
a client-grossed total as `amount`. The UI owned fee policy while Gift intake
already owned saga creation. Two adapters (checkout + Gift intake) quoting
different numbers is the deletion-test signal: rates belong behind one Core
**module** whose **interface** is the test surface.

Tenant processor-cost attribution ([ADR-0060](../../../docs/adr/0060-processor-cost-attribution-policy.md))
is a different concern. This change is the donor cover-fees opt-in.

## Goals

- One Core Gift processing-fee policy module in integer cents.
- Checkout stays a thin **adapter**: dollars in/out, no rates, no rounding.
- `POST /api/donate` `amount` is the donor-entered gift. Gift intake recomputes
  charged cents and never trusts a client total.
- First-shot PaymentIntent metadata may carry the quote without overriding
  claim identity (`donation_id` last).
- Copy talks about estimated processing costs, never “100% reaches the field.”

## Non-goals

- Rewrite the ~2000-line checkout client, operation-shell, or contribution
  command.
- Enable live ACH or wallet Stripe confirm.
- Flip the cover-fees default (stays `false`).
- Tenant fee-config matrix or a new database column.
- Change `begin_donation_saga` `p_amount` meaning (still charged cents).
- Apply cover-fees on staff `POST /api/donations`.
- Recurring installment recompute (checkout still coerces monthly to one-time).
- Bump the repo Stripe API version pin.
- Reopen ADR-0060.

_Note, 22 December 2026: two of these lines describe the code as it was when this
change was written. Pull request #3275, merged on 17 December 2026, made monthly
checkout start a monthly card gift, whose intake uses the same quote. #2681
retired staff `POST /api/donations` on 30 November 2026, so the Staff path section
below is history too._

## Decisions

### Core module, two adapters (real seam)

`packages/api/src/donate/fee-policy.ts` is client-safe (no `next/server`).
Public **interface**:

- `quoteGiftProcessingFee({ giftAmountCents, coverFees, paymentMethod })`
- `resolveGiftIntakeCharge({ amount, coverFees, paymentMethod })` — dollars in
- `toGiftProcessingFeeStripeMetadata(quote)`

Checkout (`checkout-donation.ts`) and Gift intake (`donate/index.ts`) are the
two **adapters**. One adapter would be a hypothetical seam; two make it real.

### Schedules

- Card and wallet: US card-not-present estimate, `2.9% + 30¢`.
- ACH: US bank debit `0.8%` capped at `$5`. Gross-up is uncapped
  `charged ≈ gift / 0.992` until the cap binds (near a `$620` gift).
- Work in integer cents. Percent-plus-fixed:
  `chargedCents = round((giftCents + fixedCents) / (1 - percent))`.

### POST contract

New checkout posts gift `100` + `cover_fees: true`. Older clients that posted
grossed `amount: 103.30` with no flags still charge `10330` as the gift because
`cover_fees` defaults to false. Mixing `103.30` + `cover_fees: true` would
double-gross-up; tests lock gift `100`.

### PaymentIntent extras vs recovery

Quote fields go on first-shot PaymentIntent metadata and on
`donation_saga_outbox.fee_extras`. Recovery and batch processors load stored
extras before PaymentIntent create. A lookup or parse failure must fail closed.
An empty stored `{}` (GraphQL or legacy begin without a Gift quote) still omits
`payment_method_types`. HTTP donate replay with matching charged cents treats
that empty/legacy default as absent, not as a colliding quote. It passes the
stored absence to the saga and leaves stored extras empty, preserving the
original fee metadata and payment-method parameters. Empty extras do not
prove that no provider request occurred: a PaymentIntent may have succeeded
before its database completion write failed. This replay-safety correction
supersedes the earlier instruction to fill legacy extras. A stored full quote
that differs from the current extras still `409`s. HTTP replay compares stored
extras under a database row lock before claiming, so a quote hydrated by an
older in-flight request is also checked without consuming a recovery attempt.
A database trigger freezes fee extras, including absence, once processing has
begun and prevents replacing an existing quote. Replays never persist caller extras.
Recovery and batch first-shot
PaymentIntents MAY omit extras only for that empty/legacy `{}`; newly quoted
Guest Giving rows keep stored extras including `payment_method` because
`p_amount` does not preserve method. Documented in the donation-saga-outbox
runbook.

### Staff path

`packages/api/src/donations/index.ts` already sends charged cents. Cover-fees
is Guest Giving Gift intake only.

## Risks

- Old clients that already grossed `amount` keep charging that figure as the
  gift. That is the compatibility contract, not a bug.
- ACH/wallet quotes can appear on the payment step while live confirm stays
  blocked. Tests lock the reject-before-POST behavior.
- Estimated fee ≠ Stripe settlement. Copy must stay “estimated.”
- Never hydrate an empty legacy quote during HTTP donate replay. The provider
  may have seen the original request even if Core still needs to complete it.
  Newly quoted gifts persist their quote atomically at intake; a later replay
  cannot replace a stored full quote. Caller-actor metadata is a separate
  pre-existing recovery limitation: the outbox does not retain the first
  provider actor, so a worker retry can still change `metadata.user_id`. This
  fee repair does not reconstruct that identity or prove actor-independent
  recovery. See the operational guide for the bounded verification claim.

## Verification

- Unit tests at the Core **interface**, schema defaults, Gift intake `p_amount`,
  saga metadata merge, checkout adapter POST body, and cover-fees UI.
- `bun run openspec:validate`.

### Preview validation prerequisite

The exact-head admin preview failed before compilation because Vercel's build
image used Bun 1.3.14 against the Bun 1.4.0 frozen lockfile. Pin only installation
in the three app Vercel configs with `bunx bun@1.4.0 install`; keep Node Functions,
app build commands, deployment targeting, and the frozen lockfile unchanged.

### Migration rollout

Apply `20261001053404_preserve_donation_saga_fee_replay.sql` before deploying
HTTP replay code that calls the fee-aware claim RPC. The new RPC is invoker-only
and service-role-only; existing claim/recovery RPCs and RLS remain unchanged.
Older in-flight writers cannot change a quote after processing has started.
Application rollback can retain the protective trigger; database rollback
requires pausing donation processors first. The required migration CI job runs
the rollback-only SQL proof after the ordinary seed.

### Hosted smoke identity

Preview smoke exposed production-bound datasource/provider settings and a QA
identity that could not sign into the isolated test project. Preview-only
configuration now uses the dedicated development datasource and test-mode
provider keys. Use separate preview CI credentials for a test identity with
legitimate scoped surface access and donor/missionary fixture records. Restore
the committed membership lookup RPC in that test datasource; do not weaken
application authorization to satisfy smoke. Existing QA credentials remain the
workflow fallback.
