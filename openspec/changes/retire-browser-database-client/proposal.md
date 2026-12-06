## Why

The accepted `platform-boundaries` requirements still describe a browser that
reads and writes Supabase tables itself: browser-visible table state through
TanStack DB collections over the repo-owned Supabase adapter wrapper,
collection mutations written by the browser under row security, and Realtime
on by default for visible tables.

Core no longer works that way. Since AL-2671 N6 pull request 1 no page script
holds a session, and every app's pages call their own `/api` routes through
`ownApiFetch`. What was left of the browser database client (the adapter
wrapper and its 13 table collections, the seeded admin workspace collections,
the browser client itself, the data-table mutation and Realtime hooks, and the
two `packages/lib` modules that used it) had no product importer. N6 part 3a
(`adopt-tenant-owned-domains` task 8.1, the first-party data path) deletes it,
and a test now holds that no product module makes a browser database client.
The requirements must say what is true after that change.

## What Changes

- **Supabase TanStack DB Collections Own Browser-Visible Table State:**
  browser-visible table state reaches the browser only through the app's own
  API, by `@asym/database/hooks` and route-backed collections. No product
  module makes a browser database client. Storage is the one named exception:
  a page may load a public object and send a signed upload to the project's
  own host, by path. The requirement keeps its name and gets a new binding
  contract section; the earlier section stays as history.
- **Collection Mutations Are Limited To Simple RLS-Allowed Writes:** a
  collection mutation writes through the app's own route and rolls back when
  the route refuses it. The list of what a collection mutation must never own
  is unchanged.
- **Realtime Exposure Is Explicit And RLS-Gated:** no browser subscribes to
  Realtime Postgres Changes. A view that should follow other people's writes
  refetches through the app's own route. The publication exclusions are
  unchanged.
- **Server Read Helpers Do Not Weaken Command Boundaries:** `queryOnce` runs
  only in the server helper `querySupabaseCollectionOnce`, named as the one
  remaining caller of the Supabase TanStack DB adapter, kept until the pull
  request that retires the adapter. No scenario starts from a browser
  collection query any more.
- **Collection Registry Documents Data Ownership And Exclusions:** the kinds
  are the ones that exist (route-backed, derived, server read helper,
  server-only, legacy temporary); no kind describes a browser that reads a
  table, and the registry records that no entry syncs Realtime. In the
  local-only scenario such a collection becomes route-backed or goes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `platform-boundaries`: the five requirements above.

## Impact

- Code in the same pull request: the deleted modules, the pin in
  `tests/unit/packages/database/session-cookie.test.ts`, and
  `scripts/verify/data-boundary-check.mjs`, which refuses a browser database
  client in any product module of `apps/**` or `packages/**`.
- Words in the same pull request: the root `AGENTS.md` data ownership line,
  `packages/database/AGENTS.md`, the data-access boundary guide, the client
  usage matrix, the backend and frontend rulebooks, the TanStack integration
  guide and inventory, the three apps' `AGENTS.md`, the architecture overview,
  the environment variable audit, and the Supabase auth, App Router and app
  architecture skills.
- No database, route, API or runtime behavior changes: nothing reached the
  deleted modules.

## Rollback

Revert the pull request. The deleted modules return unreached, the pin and the
gate return to their earlier form, and this change leaves the active set
without touching the accepted spec.
