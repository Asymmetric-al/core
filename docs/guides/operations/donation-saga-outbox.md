# Donation Saga Outbox Operations

> **Retired.** AL-2681 (WP8a part 2) retired every TypeScript part of this flow: the legacy `POST /api/donate` in part 2b; `POST /api/donations`, GraphQL `createDonation`, `POST /api/donate/outbox` and the saga recovery job in part C-2a; the legacy `/api/webhooks/stripe` route and its Stripe event job in part C-2b. The legacy SQL (`begin_donation_saga` and the rest) stays callable until WP8b's contract step; this runbook is kept as a record of it.

## Purpose

This runbook documents the Stripe donation saga/outbox flow used by `POST /api/donate`, `POST /api/donations`, GraphQL `createDonation`, and the outbox processor endpoint `POST /api/donate/outbox`, which Mission Control (the admin app) serves.

The goal is to keep all database mutations transactional while coordinating cross-system side effects (Stripe customer + PaymentIntent creation) with retries and dead-letter handling.

## Flow Summary

1. Donation entry points validate input and start the DB transaction through the Gift Intake Begin Command (`beginGiftIntake` in `@asym/api`). That command calls `begin_donation_saga`. HTTP donate, HTTP donations, and GraphQL `createDonation` MUST NOT call the RPC directly.
2. `begin_donation_saga` atomically:
   - creates/reuses donor
   - inserts a donation row (`status=processing`)
   - inserts transactional audit log (`donation_initiated`)
   - enqueues one row in `donation_saga_outbox`
3. `POST /api/donate` and `POST /api/donations` attempt immediate processing via `processDonationSagaOutboxEvent`.
4. GraphQL `createDonation` uses the same Gift Intake Begin Command and stays enqueue-only: it returns the donation without processing the outbox. Stripe side effects run through the outbox worker.
5. If immediate processing does not finish, outbox processing continues through Mission Control's `POST /api/donate/outbox`.

## Guest Giving charged amount

Guest Giving `POST /api/donate` treats `amount` as the donor-entered gift in
dollars. Gift processing-fee policy recomputes charged cents from `cover_fees`
and `payment_method` before `begin_donation_saga`. `p_amount` is still charged
cents.

Gift intake persists quote extras on the outbox in the same transaction that
creates the donation (`gift_amount_cents`, `cover_fees`, `payment_method`,
`cover_amount_cents`, `estimated_fee_cents`). Processing copies that quote to
PaymentIntent metadata without overriding donation identity.

Recovery and batch workers (`processDueDonationSagaOutboxEvents`, admin
replay) load stored `fee_extras` before PaymentIntent create. A lookup or
parse failure MUST fail closed (no Stripe create). Stored extras bind
`payment_method_types` even when the caller omits extras. An empty stored
`{}` (GraphQL or legacy begin without a Gift quote) still omits
`payment_method_types` and keeps `automatic_payment_methods`. Recovery MAY
omit extras only for that empty/legacy `{}`; newly quoted Guest Giving rows
keep stored extras including `payment_method` because `p_amount` does not
preserve method. Stored Gift extras are immutable: a colliding
caller quote is rejected before claim; a matching quote is not rewritten.

Gift intake is USD-only. Non-USD `currency` values fail validation before
`begin_donation_saga`. First-shot Gift intake binds the PaymentIntent to the
quoted method (`card`/`wallet` → `payment_method_types: ["card"]`, `ach` →
`["us_bank_account"]`).

On idempotent replay (`begin_donation_saga.replayed`), Gift intake loads the
stored `donations.amount` and `donation_saga_outbox.fee_extras` and:

- returns `409` when charged cents do not match the recomputed quote
- returns `409` when charged cents match but a stored full fee quote differs
  from the current quote
- continues when charged cents match and stored extras are empty/legacy `{}`
  (or otherwise absent), omitting fee metadata so the saga preserves its original
  fee-related provider parameters and leaves empty stored extras unchanged
- returns `500` when stored extras cannot be loaded or are malformed
- processes the existing outbox without rewriting matching stored extras

An empty legacy quote is not evidence that Stripe has never seen the request.
The provider may have created a PaymentIntent before a database completion write
failed. Hydrating that retry with new fee metadata or payment-method types changes
its parameters under the same idempotency key and can strand the saga. This
replaces the earlier instruction to fill legacy extras; modern stored quotes and
first-shot intake persistence remain unchanged.

Verification:

1. POST the same idempotency key with a different charged amount → `409`.
2. POST the same key with matching charged cents but different fee extras →
   `409`.
3. POST the same key with matching charged cents and matching extras → `200`
   and no rewrite of stored extras.
4. POST the same key with matching charged cents and stored `fee_extras: {}`
   → `200` (or the existing processing response) with no fee metadata supplied
   to the saga and no stored-extras rewrite.
5. POST `currency=eur` → `400` before `begin_donation_saga`.
6. First-shot card Gift PaymentIntents use `payment_method_types: ["card"]`
   and omit `automatic_payment_methods`.
7. Recovery of stored ACH extras binds `payment_method_types: ["us_bank_account"]`
   even when the worker omits extras.
8. Simulate provider success followed by a failed completion write, then POST
   the same legacy gift again with the original actor and customer → the same
   PaymentIntent completes, both provider requests have identical parameters,
   and stored extras remain `{}`. Covered by
   `packages/api/tests/unit/donate-post-charge.test.ts` using the real saga with
   deterministic database and provider boundaries.

### Replay migration rollout

Apply `20261001053404_preserve_donation_saga_fee_replay.sql` before deploying
this HTTP replay path. The service-role-only fee-aware claim compares quotes
under a row lock before incrementing attempts. Conflicting requests return
`409` without recording a donation failure. The fee-extras trigger preserves
both full quotes and legacy absence after processing begins, including when an
older in-flight writer tries to hydrate the row. Existing worker claim and
recovery RPCs remain compatible. Keep the protective trigger during an
application rollback; pause donation processors before any database rollback.

### Separate actor-recovery limitation

This fee repair does not establish actor-independent provider recovery. The
background worker supplies `WORKFLOW_SYSTEM_ACTOR_ID`, while HTTP processing
supplies the authenticated actor; the saga currently copies that caller into
PaymentIntent `metadata.user_id`. A different retry actor can still change
provider parameters under the same idempotency key, even with an unchanged full
fee quote. The outbox does not retain the first provider caller. The intake audit
actor alone cannot reconstruct it because a worker may have sent the first
provider request. Do not guess historical attribution, remove it, or invent a
new payment identity to make recovery pass. Immutable first-provider identity
and an evidence-backed legacy recovery rule require a separate source-recovery
change; the regression above proves the same-actor HTTP fee replay only.

Staff `POST /api/donations` does not run Gift processing-fee policy. That path
already sends charged cents as `p_amount`.

## Outbox State Model

`donation_saga_outbox.status` values:

- `pending`: ready to process
- `processing`: currently locked by a worker
- `failed`: temporary failure, retry scheduled
- `completed`: Stripe side effects successfully applied
- `dead_letter`: terminal failure after max retries

Related donation status transitions:

- `processing` -> `pending` on successful Stripe PaymentIntent creation
- `processing`/`pending` -> `failed` when moved to dead letter

## Idempotency

- Caller idempotency key is required and read from `idempotency-key` / `x-idempotency-key`.
- Requests missing an idempotency key fail with `400`.
- `begin_donation_saga` enforces idempotency through:
  - advisory transaction lock by key
  - unique `donation_saga_outbox.idempotency_key`
  - replay response with existing `outbox_id`/`donation_id`
- Stripe side effects are idempotent per saga key:
  - customer creation uses `<idempotencyKey>:customer`
  - PaymentIntent creation uses `<idempotencyKey>:payment_intent`

## Stripe API Version

Server-side Stripe clients use the shared `STRIPE_API_VERSION` pin in
`packages/api/src/stripe/api-version.ts`. When upgrading the Stripe SDK, confirm
the Stripe Dashboard account default and production webhook endpoint API version
match the repo pin before deploying.

Pre-deploy checklist for Stripe API-version changes:

- Confirm the Stripe Dashboard account default API version matches the repo pin.
- Confirm the production webhook endpoint API version matches the repo pin.
- Run a staging donor checkout payment end-to-end.
- Replay one test/staging donation saga outbox row from the admin contribution
  replay tooling before using replay against production data.
- Verify the billing portal opens for a donor with a Stripe customer.
- Deliver a signed Stripe webhook smoke event and confirm duplicate delivery is
  ignored rather than reprocessed.

## Admin contribution replay

`POST /api/admin/contributions/replay` (staff/admin) can replay one target at a
time: a stored Stripe raw event, a donation saga outbox row, a staged gift, or a
receipt send log.

Stripe clients created for replay use the shared `createStripeClient` factory and
therefore the repo pin (`STRIPE_API_VERSION`, currently `2026-05-27.dahlia`).

- **Donation saga outbox replay** (`donationSagaOutboxId`): calls
  `processDonationSagaOutboxEvent` with a live Stripe client. Customer and
  PaymentIntent creation run against Stripe at the pinned API version. Use only
  in staging or after validating one row in a lower environment.
- **Stripe raw event replay** (`stripeEventId`): re-processes the stored webhook
  payload through `handleStripeWebhookEvent`. It does not re-fetch the event from
  Stripe; side effects depend on the stored JSON and current DB idempotency
  guards (for example `claim_stripe_raw_event`).

Before replaying production rows after an API-version bump, complete the
pre-deploy checklist above and confirm Dashboard + webhook endpoint versions
match the repo pin.

## Processing Endpoints

### Donor request path

- `POST /api/donate`
- Starts saga and attempts immediate processing.
- Returns:
  - `200` with `clientSecret` + `paymentIntentId` when completed
  - `202` when still processing
  - `4xx/5xx` on validation or terminal error

### Admin/staff backfill path

- `POST /api/donate/outbox?limit=<n>`, on Mission Control (the admin app). The donor app does not serve it: its proxy fixes the donor class, and a donor row holds no capability.
- Requires the `admin.gifts.manage` capability. Every live staff row holds it (the `staff_base` bundle), and the request acts in the tenant of the caller's staff row (AL-2675).
- Claims due outbox rows in one DB call using `claim_due_donation_saga_events(p_limit, p_lock_id)`, then processes each claimed row.
- Use for scheduled retries and operational catch-up.

## Retry and Dead-Letter Behavior

- Failure recording is done through `record_donation_saga_failure`.
- Retry delay defaults to 60 seconds.
- Dead-letter threshold defaults to 5 attempts.
- On dead-letter transition:
  - donation row is marked `failed`
  - audit log `donation_failed` is written transactionally

## Recommended Scheduler

Use a secure internal scheduler to call:

- `POST /api/donate/outbox?limit=25`
- interval: every 1-2 minutes

Call Mission Control's host, with a login that holds a live staff row in each tenant to process.

## Monitoring Queries

Pending/failed backlog:

```sql
select status, count(*)
from public.donation_saga_outbox
group by status
order by status;
```

Stale processing rows:

```sql
select id, donation_id, processor_locked_at, attempt_count
from public.donation_saga_outbox
where status = 'processing'
order by processor_locked_at asc;
```

Dead-letter rows:

```sql
select id, donation_id, attempt_count, last_error_code, last_error_message, updated_at
from public.donation_saga_outbox
where status = 'dead_letter'
order by updated_at desc;
```

## Manual Recovery Steps

1. Inspect outbox row + donation row + Stripe dashboard event history.
2. If Stripe side effect did not occur, reset row to retry:
   - set `status='failed'`
   - clear lock fields
   - set `next_attempt_at=now()`
3. If Stripe already succeeded but DB transition failed, run the completion RPC with the known PaymentIntent id.
4. For permanently invalid requests, keep `dead_letter` and resolve through support workflows.

## Safety Notes

- Never expose Stripe secret keys to client code.
- Keep RLS assumptions unchanged for app reads; admin client remains server-only.
- Do not manually delete outbox rows unless the linked donation lifecycle is fully reconciled.

## Verification

Confirm GraphQL Gift begin stays enqueue-only while HTTP donate and donations still process the outbox:

```sh
bunx vitest run tests/unit/graphql-gift-engagement-adapters.test.ts packages/api/tests/unit/begin-gift-intake.test.ts
```

Those tests lock `packages/graphql/handler.ts` to `amountCents: args.input.amount` with no `processDonationSagaOutboxEvent`, and they lock HTTP donate/donations to keep `processDonationSagaOutboxEvent` after `beginGiftIntake`. Donations must not convert dollars with `Math.round(amount * 100)`.
