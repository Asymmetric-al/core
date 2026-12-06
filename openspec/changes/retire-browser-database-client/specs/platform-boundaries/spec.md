## MODIFIED Requirements

### Requirement: Supabase TanStack DB Collections Own Browser-Visible Table State

Browser-visible table state MUST reach the browser only through the app's own API: app-facing hooks owned by `packages/database/hooks` and route-backed TanStack DB collections owned by `packages/database/collections`, which call the app's `/api` routes through `ownApiFetch` in `@asym/database/own-api`.

Every clause in `openspec/contracts/platform-boundaries.md#contract-dccb38afaa8d5a92ed9e` MUST apply without exception.

#### Scenario: A browser feature needs a list of RLS-safe table rows

- GIVEN a browser-visible feature needs rows from a Supabase table that is safe
  for the user under RLS
- WHEN an agent chooses a data-access pattern
- THEN the feature reads them through an `@asym/database` hook or route-backed
  collection that calls the app's own API
- AND it does not make a browser database client or read the table from the
  browser

#### Scenario: A table is not safe under current RLS

- GIVEN a table contains secret-bearing, finance-sensitive, private, or
  tenant-wide rows without production-safe RLS and redaction
- WHEN an agent considers showing its rows in the browser
- THEN the app's own route answers only what the caller may see, through a
  server read model or redaction
- AND no browser path reads the table directly

### Requirement: Collection Mutations Are Limited To Simple RLS-Allowed Writes

TanStack DB collection mutations MUST be limited to single-table,
user-initiated CRUD actions that the app's own route authorizes, when
optimistic UI is appropriate.

Collection mutations MUST NOT own payments, donation creation or confirmation,
refunds, receipts, tax documents, email sending, webhooks, audit logs,
service-role operations, role changes, RPC counter workflows, multi-table
business workflows, external system sync, file processing, payouts, or anything
involving secrets.

#### Scenario: A user edits a simple preference row

- GIVEN the app's own route allows the user to update a single preference row
- WHEN the UI applies an optimistic update
- THEN a collection mutation may send the write to that route
- AND the mutation rolls back if the route refuses the write

#### Scenario: A donor submits a payment or donation

- GIVEN a donor action creates or confirms money movement
- WHEN the implementation chooses where the mutation belongs
- THEN the action remains behind a server command boundary
- AND the browser collection only reflects safe resulting state after the
  server-owned workflow persists it

### Requirement: Server Read Helpers Do Not Weaken Command Boundaries

TanStack DB `queryOnce` MUST run only in the server helper
`querySupabaseCollectionOnce` (`@asym/database/collections/query-once`) and its
tests. That helper, the one remaining caller of the Supabase TanStack DB
adapter, reads on the server and is kept only until the pull request that
retires the adapter.

Server code MUST keep SQL, views, functions or API read models when they are
simpler, safer, aggregate-heavy, service-role dependent or command-adjacent.

#### Scenario: A server component needs the same safe filtered list as a browser hook

- GIVEN a server component needs the same bounded, filtered list that a
  browser hook shows from the app's own API
- WHEN `queryOnce` can express that read without broadening data exposure or
  pulling excessive data into memory
- THEN the server may use the approved `querySupabaseCollectionOnce` helper
- AND it does not create an ad hoc Supabase client or collection adapter

#### Scenario: A finance report needs authoritative aggregate data

- GIVEN a report needs aggregate-heavy or finance-authoritative data
- WHEN an agent considers replacing the report path with TanStack DB
- THEN the report stays server-side through SQL, views, functions, or server
  Supabase queries
- AND TanStack DB may only display bounded report results when appropriate

### Requirement: Realtime Exposure Is Explicit And RLS-Gated

No browser MAY subscribe to Realtime Postgres Changes. A browser-visible view
that should follow writes by other people or by server commands MUST refetch
through the app's own API.

Internal, high-churn, sensitive, large-payload, audit, webhook, payment, sync,
and non-UI tables MUST stay out of the `supabase_realtime` publication unless a
specific product need and RLS design justify inclusion.

#### Scenario: A feed table is browser-visible and RLS-safe

- GIVEN a feed table is visible to the current user under RLS
- WHEN the feed should update after other users or server commands write rows
- THEN the feed refetches them through the app's own route
- AND no browser subscribes to Realtime, and the collection registry records
  no Realtime sync

#### Scenario: A webhook log or payment attempt table changes frequently

- GIVEN a table contains webhook logs, provider internals, payment attempts,
  audit events, large payloads, or internal sync state
- WHEN an agent considers enabling Realtime for convenience
- THEN the table remains excluded from Realtime
- AND any UI that needs status uses a safe server read model or bounded polling
  strategy

### Requirement: Collection Registry Documents Data Ownership And Exclusions

The platform MUST keep a collection registry
(`packages/database/collections/registry.ts`) that names each shared collection
or collection-like source by kind: route-backed (reads the app's own API),
derived, server read helper, server-only (read only by server code) or legacy
temporary. No kind is a browser reading a table. Each entry MUST show its RLS
posture, mutation policy and browser/server exclusions, and the registry MUST
record that no entry syncs Realtime to the browser.

#### Scenario: A developer adds a new browser data feature

- GIVEN a developer needs to know which collection owns a feature's data
- WHEN they inspect the registry
- THEN they can identify the route-backed collection or server read path
- AND they can see which route it reads and which writes stay server commands

#### Scenario: A local-only collection remains after migration

- GIVEN a collection was local-only or demo-only before page code moved onto
  the app's own API
- WHEN it would remain in the codebase
- THEN it becomes a route-backed collection or is removed, since the registry
  has no local-only kind
- AND a table it stood for that is not safe to show as it is stays
  server-only, reached only through the app's own API
