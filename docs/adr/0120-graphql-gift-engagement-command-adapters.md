# ADR-0120: GraphQL Gift and engagement adapters share Core command modules

**Status:** Accepted

## Context

GraphQL Yoga in `packages/graphql/handler.ts` created Gifts through
`begin_donation_saga` and applied Ministry Update likes, prayers, and comments
through the atomic engagement RPCs. HTTP donate, donations, and reaction
routes already owned those same writes. Two money paths and two engagement
paths meant a Gift or reaction bug had to be fixed twice, and GraphQL could
drift from HTTP on amount units, cache tags, or outbox processing.

The public-content contract already lives in `packages/api`
([ADR-0027](./0027-transport-agnostic-public-content-reader.md)). The data
access boundary names `packages/api/src/*` as the canonical layer for business
database logic. GraphQL is a shared-record surface adapter, not a second
product surface and not a second command owner.

Folding GraphQL comments onto the HTTP comments POST would be wrong: that
route is a read-only demo no-op. Adding GraphQL fire mutations, converting
GraphQL amounts, or starting Stripe from GraphQL `createDonation` would change
product contracts this slice does not own. Reopening the donation saga outbox
shape is out of scope.

## Decision

Gift begin, Ministry Update reactions, and GraphQL Ministry Update comments go
through Core command modules in `@asym/api`. HTTP and GraphQL adapters call
those modules; they do not name the RPCs.

- **Gift Intake Begin Command** (`beginGiftIntake`) starts a Gift through
  `begin_donation_saga` and returns donation id, outbox id, and replayed.
  It does not process the outbox and does not import `next/cache`. Amount
  units stay adapter-owned: HTTP donate converts dollars to cents; GraphQL
  and HTTP donations pass stored cents.
- HTTP donate and donations adapters still resolve Stripe before begin and
  still call `processDonationSagaOutboxEvent` after a successful begin.
  GraphQL Gift intake stays enqueue-only. Outbox workers remain the Stripe
  side-effect path for GraphQL `createDonation`.
- **Ministry Update Reaction Command** (`applyMinistryUpdateReaction`) owns
  RPC names for like, prayer, and fire plus cache revalidation when a change
  applied. HTTP reaction adapters name the kind and own surface copy. GraphQL
  still exposes only like and prayer; fire stays HTTP-only.
- **Ministry Update Comment Command** (`addMinistryUpdateComment`) persists a
  comment through `atomic_add_post_comment` and returns the comment id. It
  does not revalidate. GraphQL selects, maps, and revalidates after the
  command returns. HTTP comments POST remains the read-only demo no-op.

Generated Supabase RPC overloads are not assignable to the structural command
client. Yoga wraps `rpc` once with `as never` at that seam instead of leaking
`any` into adapters.

## Consequences

- A Gift begin or reaction persistence change lives in one module. HTTP and
  GraphQL adapters keep their contracts (status codes, GraphQL error strings,
  enqueue-only GraphQL Gift, HTTP outbox processing).
- GraphQL handler mutations for Gift and engagement no longer contain
  `begin_donation_saga` or the atomic like/pray/comment RPC names.
- The GraphQL gateway exception on the data access boundary covers remaining
  queries and selects, not Gift or engagement mutations.
- Guest Giving fee policy and cover-fees stay off GraphQL `createDonation`.
  Contribution-command deepening stays on its own branch.

## Related decisions

- [ADR-0027 — Transport-agnostic public-content reader](./0027-transport-agnostic-public-content-reader.md)
  (`packages/api` as the shared package home)
- [Data access boundary](../guides/architecture/data-access-boundary.md)
- Donation saga outbox runbook:
  [donation-saga-outbox.md](../guides/operations/donation-saga-outbox.md)

## Amendments

### 2026-12-11: the donor GraphQL endpoint is retired (D-07)

- **The endpoint is retired.** Under the implementation record's default
  D-07 ("Retire"), AL-2677 (WP4b PR 9) deleted
  `apps/donor/app/api/graphql/route.ts` and the `packages/graphql` workspace,
  after a read of production logs found no request to any GraphQL path.
  A request the donor proxy admits to `/api/graphql` now falls through to the
  donor `api/[...slug]` catch-all, whose seven exported methods (`GET`,
  `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`) each answer 404. The
  proxy can answer first: it refuses any request carrying a `service-worker`
  header with 403 (`apps/donor/proxy.ts`).
- **The engagement command modules are deleted.** `beginGiftIntake` no
  longer exists: AL-2681 (WP8a part 2) retired GraphQL `createDonation` and
  the legacy HTTP donation writers. `POST /api/donations` is gone,
  `POST /api/donate` now mounts the guest intake in place of the legacy saga
  route, and `GET /api/donations` stays. `applyMinistryUpdateReaction` and
  `addMinistryUpdateComment` lost their only callers with the handler, so
  AL-2677 (WP4b PR 9) deleted both modules, their `packages/api` exports and
  their tests. It also deleted `DONATION_WITH_PARTIES_SELECT` and
  `SUPPORTER_DONATION_SELECT`, the two donation selects only the handler read.
  The HTTP reaction routes call `react_to_ministry_update`, and the HTTP
  comments POST stays a read-only demo no-op. A reaction route revalidates
  the post's cache tag only when `react_to_ministry_update` reports that the
  change applied. The SQL functions that only the deleted modules called stay
  until a contract migration drops them.
- **The boundary exception is gone.** The data access boundary no longer lists
  `packages/graphql/handler.ts`, and its service-role allowlist entry and
  ceiling row are removed, taking the allowlist to 51 entries and 70 sites.
- The Context, Decision and Consequences above are dated history from when
  the endpoint was live.

### 2026-12-22: the HTTP comments POST refuses, and `fire` is retired (AL-2911)

- `POST /api/posts/[postId]/comments` no longer answers success for a comment
  it does not save. It answers 403 and says that nothing was posted, until
  comments are saved.
- The HTTP `fire` reaction routes are removed. The reaction routes that remain
  are like and prayer, the two acknowledgements that
  [ADR-0129](./0129-bounded-supporter-response-profiles.md) keeps. The stored
  counts and the SQL functions stay until a contract migration drops them.
