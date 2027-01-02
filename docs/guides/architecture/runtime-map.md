# API Runtime Map

## Purpose

This project runs API routes with a Node.js runtime policy, and Next.js 16 Cache Components enabled (`cacheComponents: true`). In this mode, route segment config exports are disabled across App Router segment files, and route-level runtime exports can trigger build failures. Several handlers and shared implementations depend on Node-only behavior, including admin access paths that rely on `SUPABASE_SERVICE_ROLE_KEY`, request/session flows that use `next/headers` `cookies()`, and payment flows that use the Stripe SDK.

## Triggers

Use this map before adding or changing an App Router segment or any Phase 22
D10-D18 preview, public-read, cache, metadata, media, measurement, authoring,
subject-composition, or containment path.

## Workflow

1. Identify the exact Tenant, Legal Entity, environment, Site, Page Family, Page,
   locale, and applicable D10-D18 owner contract; for public serving identify the
   exact release generation, and for preview identify the exact saved revision or
   immutable candidate.
2. For preview, re-prove D10 exact-target authorization before private no-store
   output. For public serving, re-prove D2 release, Phase 10 safety, D8 route, and
   current-serving admission before cache access or public output.
3. Invoke the owner boundary. Public positive output may use only the admitted
   release; preview may use only its selected authorized target and never the
   published cache. Adverse or unknown facts deny the affected output before
   broader rebuild.
4. Run the applicable structural and runtime checks, then record exact changed
   paths and blast radius.

## Checklist

- [ ] No forbidden route-segment export was added.
- [ ] Preview authorization occurs before private output, and public
      current-serving admission occurs before public cache access or output.
- [ ] Adverse or unknown changes contain positive output first, with no stale
      fallback restoring it.
- [ ] Exact changed paths, blast radius, and verification results are recorded.

## Rule

For every `apps/*/app/**/{route,layout,page}.{ts,tsx,js,jsx,mts,mjs}` file while `cacheComponents` is enabled:

- Do **not** add route segment exports for `runtime`, `dynamic`, `dynamicParams`, `revalidate`, `fetchCache`, `preferredRegion`, or `maxDuration`.
- For API route handlers specifically, treat `export const runtime = ...` as build-breaking in this repo.
- Rely on framework defaults and handler-level implementation constraints instead of segment config exports.

## Public Runtime Contract (Phase 5)

Phase 5 (Public Website Runtime Contract) governs how the public tenant
website reads, caches, and previews content
(`docs/prds/sitestacker-parity/phase-05-public-website-runtime-contract.md`;
ADRs 0026–0030):

- **One reader choke-point.** The public site reads published pages, menus and
  frames only through `packages/api/src/cms/public` (server-only).
  `readPublicRelease` asks the address check first, then returns the live
  release of that host and path, or nothing. It never opens Payload documents
  or the `cms` schema: raw Payload reads (`payload.find`/`findByID`) in public
  code paths are forbidden by a hard-blocking lint, and the sole-entry
  allowlist is empty. The prototype `/api/cms/public/*` routes were retired in
  WP6 part 2a (AL-2679).
- **Function-level caching only.** A release never changes, so its body is
  cached with `use cache` under its host, path, release ID, Site and
  generation; **cache-key isolation comes from these arguments** (tags are
  invalidation-only). Every request passes the address check before it, so
  nothing has to expire on publish or withdrawal, and the planned cross-app
  publish signal was not built (amendment to ADR-0030). A page that links to a
  fund is the exception: it is read again on every request, because its buttons
  follow the fund. Request-specific values (host, headers, draft state) are
  read outside `use cache` and passed as arguments.
- **No route-segment cache config.** The segment-config rule above is a hard
  contract for the public app: no `revalidate`/`dynamic`/etc. anywhere in
  public routes — a structural CI assertion enforces it. Draft Mode is a
  dynamic-rendering switch only. Phase 22 D10 independently requires current
  exact Phase 12 authorization for one saved revision or immutable candidate,
  re-proved on every HTML/data/media/refresh request, plus private/no-store and
  non-indexable response handling. A Draft Mode cookie grants no authority and
  preview never populates the published cache.
- **Phase 22 D14 presentation split.** The Phase 22 compiler owns the immutable
  release-bound Public Search & Sharing Presentation Manifest and its distinct
  Search/Share semantics; the Phase 5 runtime owns exact verified-host/Site/
  locale HTTP, complete initial HTML/head, `GET`/`HEAD`, canonical/alternate,
  robots and sharded-sitemap, certified-card/asset, and cache transport. Every
  output resolves one current manifest coverage digest. There is no client-only
  or bot-only metadata authority, root/cross-Site/unsafe-locale fallback, raw
  CMS/CRM/Storage read, or provider-index state as truth. Current global SEO
  helpers, raw/name-derived worker URLs, generic JSON-LD, fictional Update share
  URLs, and inert Share controls are migration evidence, not D14 compliance.
- **Phase 22 D15 transport split.** Phase 5 may serve only one same-origin,
  fixed-schema, best-effort post-render or explicit-action `POST` seam; D15
  owns the four metric meanings, exact release re-resolution, admission,
  idempotency, aggregation, correction, retention, and report coverage. `GET`,
  `HEAD`, render, RSC/prefetch, preview, sitemap, crawler, social-card, scanner,
  monitor, and provider requests never emit a Measurement Occurrence. Share and
  Give behavior runs first and never awaits measurement, so D15 failure cannot
  change the response, cache, public action, cart, or checkout. Current public-
  route Session Replay is an activation blocker and independent telemetry, not
  D15 history or transport.
- **Phase 22 D16 authoring/API split.** Missionary and staff editors are thin
  clients for one server-owned semantic authoring boundary in `packages/api`.
  They send opaque target/action identities; the server derives Tenant and actor
  scope, reauthorizes the exact D1 working revision and D3 field/block, resolves
  Phase 10 and the exact Phase 21 D10 binding, reloads the minimum source, and
  invokes a certified provider adapter. Provider credentials, raw hidden
  context, source prose in job payloads, and acceptance logic never live in
  client code or generic Tiptap/Lexical toolbars. Apply independently re-proves
  the target digest and CAS-creates one ordinary working revision. Translate to
  English additionally pins one certified source-language → existing exact
  Phase 24 English-locale pair; it creates no locale or release state.
- **Phase 22 D18 runtime-composition split.** Phase 5 executes the public
  runtime and cache mechanics; Phase 22 owns Public Ministry semantics,
  current-serving admission, and adverse-first convergence across controlled
  surfaces. No Asym-controlled HTML, RSC/data, metadata, sitemap, search,
  media, redirect, or CDN response may bypass the current-serving evaluation,
  and no Payload state, cache, deployment, provider result, or worker becomes a
  second public authority. See
  [ADR-0135](../../adr/0135-release-bound-public-ministry-runtime-composition.md).

## Shared Health Contract

`admin`, `donor`, and `missionary` expose `/api/health` through
`@asym/api/health/app`. The route stays thin in each app and returns both the
legacy `status` / `checks.supabase` fields and Phase 11 release-health metadata
under `observability`, including surface, checked time, release commit/ref,
environment, runtime, and Supabase probe latency. The production readiness
verifier reads that metadata to confirm the live release matches the target
commit when the deployment exposes a non-`unknown` commit.

Each app also serves `/api/health/migrations` through
`@asym/api/health/db` (`createMigrationHealthRoute`): it compares the migration heads its build
carries with the heads the release job recorded, read through
`public.platform_health()` with the service key, and answers 200 only when the
database holds them. The release job promotes a staged deployment only on that
answer; see [the release job runbook](../../ops/release-job.md).

When built under paths, prefix the admin and missionary rows below with
`/admin` and `/missionary` on the admitted home. Donor routes have no prefix.
Release health uses the projects’ own addresses with those same prefixes.
The assistant service and the explicit provider routes follow the exceptions
in the [architecture overview](overview.md). Function image uploads accept
a 4,000,000-byte file and at most 65,536 more bytes for multipart framing.

## Route Inventory

> **Note (2026-08-18):** Twenty CRM is retired
> ([ADR-0001](../../adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)).
> Asym Postgres owns CRM truth. Twenty gateway, webhook, projection, sync, and
> health routes are removed; do not restore them.

| App        | Route family                                                      | Runtime policy                        | Reason                                                                      |
| ---------- | ----------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| admin      | `/api/admin/accounting`                                           | Node.js (no `runtime` segment export) | Caller-session Accounting doorway and setup (`withOperation`)               |
| admin      | `/api/admin/accounting/mapping`                                   | Node.js (no `runtime` segment export) | Caller-session funds of missionaries, read and use (`withOperation`)        |
| admin      | `/api/admin/accounting/policy`                                    | Node.js (no `runtime` segment export) | Caller-session accounting rules, read and confirm (`withOperation`)         |
| admin      | `/api/admin/accounting/policy/corrections`                        | Node.js (no `runtime` segment export) | Caller-session correction rules, read and confirm (`withOperation`)         |
| admin      | `/api/admin/accounting/bank`                                      | Node.js (no `runtime` segment export) | Caller-session bank activity, read (`withOperation`)                        |
| admin      | `/api/admin/accounting/bank/accounts`                             | Node.js (no `runtime` segment export) | Caller-session bank account, added (`withOperation`)                        |
| admin      | `/api/admin/accounting/bank/confirmations`                        | Node.js (no `runtime` segment export) | Caller-session bank activity confirmed by hand (`withOperation`)            |
| admin      | `/api/admin/accounting/bank/confirmations/withdraw`               | Node.js (no `runtime` segment export) | Caller-session withdrawal of a confirmation (`withOperation`)               |
| admin      | `/api/admin/accounting/bank/files`                                | Node.js (no `runtime` segment export) | Caller-session upload link for a statement's file (`withOperation`)         |
| admin      | `/api/admin/accounting/bank/files/[fileId]`                       | Node.js (no `runtime` segment export) | Caller-session download of a kept statement's file (`withOperation`)        |
| admin      | `/api/admin/accounting/bank/files/check`                          | Node.js (no `runtime` segment export) | Caller-session check of an uploaded file (`withOperation`)                  |
| admin      | `/api/admin/accounting/bank/statements`                           | Node.js (no `runtime` segment export) | Caller-session import of a bank statement (`withOperation`)                 |
| admin      | `/api/admin/accounting/bank/statements/check`                     | Node.js (no `runtime` segment export) | Caller-session look at an import before it happens (`withOperation`)        |
| admin      | `/api/admin/accounting/bank/statements/columns`                   | Node.js (no `runtime` segment export) | Caller-session reading of a file's columns (`withOperation`)                |
| admin      | `/api/admin/accounting/bank/statements/withdraw`                  | Node.js (no `runtime` segment export) | Caller-session withdrawal of a statement (`withOperation`)                  |
| admin      | `/api/admin/accounting/reconciliation`                            | Node.js (no `runtime` segment export) | Caller-session bank reconciliations, read (`withOperation`)                 |
| admin      | `/api/admin/accounting/reconciliation/finished`                   | Node.js (no `runtime` segment export) | Caller-session finished reconciliation, read (`withOperation`)              |
| admin      | `/api/admin/accounting/reconciliation/links`                      | Node.js (no `runtime` segment export) | Caller-session ledger account of a bank account (`withOperation`)           |
| admin      | `/api/admin/accounting/reconciliation/list`                       | Node.js (no `runtime` segment export) | Caller-session rows and lines to match, read (`withOperation`)              |
| admin      | `/api/admin/accounting/reconciliation/matches`                    | Node.js (no `runtime` segment export) | Caller-session matches of a reconciliation (`withOperation`)                |
| admin      | `/api/admin/accounting/reconciliation/one`                        | Node.js (no `runtime` segment export) | Caller-session one bank reconciliation, read (`withOperation`)              |
| admin      | `/api/admin/accounting/reconciliation/settlements`                | Node.js (no `runtime` segment export) | Caller-session finish or reopening (`withOperation`)                        |
| admin      | `/api/admin/accounting/reconciliation/statements`                 | Node.js (no `runtime` segment export) | Caller-session end date and closing balance (`withOperation`)               |
| admin      | `/api/admin/accounting/terms`                                     | Node.js (no `runtime` segment export) | Caller-session donor terms, read and decide (`withOperation`)               |
| admin      | `/api/admin/accounting/books`                                     | Node.js (no `runtime` segment export) | Caller-session books, read and prepare (`withOperation`)                    |
| admin      | `/api/admin/accounting/book-check`                                | Node.js (no `runtime` segment export) | Caller-session check after a restore, read (`withOperation`)                |
| admin      | `/api/admin/accounting/book-check/parts`                          | Node.js (no `runtime` segment export) | Caller-session check of one part of the books (`withOperation`)             |
| admin      | `/api/admin/accounting/book-check/confirm`                        | Node.js (no `runtime` segment export) | Caller-session end of the check (`withOperation`)                           |
| admin      | `/api/admin/accounting/books/abandon`                             | Node.js (no `runtime` segment export) | Caller-session end of a preparation (`withOperation`)                       |
| admin      | `/api/admin/accounting/books/approve`                             | Node.js (no `runtime` segment export) | Caller-session approval of a books start (`withOperation`)                  |
| admin      | `/api/admin/accounting/books/opening`                             | Node.js (no `runtime` segment export) | Caller-session opening package, read (`withOperation`)                      |
| admin      | `/api/admin/accounting/books/opening/files`                       | Node.js (no `runtime` segment export) | Caller-session start of an evidence file (`withOperation`)                  |
| admin      | `/api/admin/accounting/books/opening/files/[fileId]`              | Node.js (no `runtime` segment export) | Caller-session download of an evidence file (`withOperation`)               |
| admin      | `/api/admin/accounting/books/opening/files/check`                 | Node.js (no `runtime` segment export) | Caller-session check of an uploaded file (`withOperation`)                  |
| admin      | `/api/admin/accounting/books/opening/files/keep`                  | Node.js (no `runtime` segment export) | Caller-session keeping of an evidence file (`withOperation`)                |
| admin      | `/api/admin/accounting/chart`                                     | Node.js (no `runtime` segment export) | Caller-session chart of accounts, read (`withOperation`)                    |
| admin      | `/api/admin/accounting/chart/accounts`                            | Node.js (no `runtime` segment export) | Caller-session change of one account (`withOperation`)                      |
| admin      | `/api/admin/accounting/chart/designations`                        | Node.js (no `runtime` segment export) | Caller-session record of a board designation (`withOperation`)              |
| admin      | `/api/admin/accounting/releases`                                  | Node.js (no `runtime` segment export) | Caller-session releases to the books, list and create (`withOperation`)     |
| admin      | `/api/admin/accounting/releases/refunds`                          | Node.js (no `runtime` segment export) | Caller-session release of refunds (`withOperation`)                         |
| admin      | `/api/admin/accounting/releases/refunds/review`                   | Node.js (no `runtime` segment export) | Caller-session read of the refunds to release (`withOperation`)             |
| admin      | `/api/admin/accounting/releases/release`                          | Node.js (no `runtime` segment export) | Caller-session read of one release (`withOperation`)                        |
| admin      | `/api/admin/accounting/releases/review`                           | Node.js (no `runtime` segment export) | Caller-session review of the gifts to release (`withOperation`)             |
| admin      | `/api/admin/accounting/releases/costs`                            | Node.js (no `runtime` segment export) | Caller-session release of processing fees (`withOperation`)                 |
| admin      | `/api/admin/accounting/releases/costs/review`                     | Node.js (no `runtime` segment export) | Caller-session read of processing fees to release (`withOperation`)         |
| admin      | `/api/admin/accounting/releases/payouts`                          | Node.js (no `runtime` segment export) | Caller-session release payouts to the books (`withOperation`)               |
| admin      | `/api/admin/accounting/releases/payouts/review`                   | Node.js (no `runtime` segment export) | Caller-session review payouts for release (`withOperation`)                 |
| admin      | `/api/admin/accounting/terms/placed`                              | Node.js (no `runtime` segment export) | Caller-session read and decide staff-placed gifts (`withOperation`)         |
| admin      | `/api/admin/accounting/releases/payouts/by-hand`                  | Node.js (no `runtime` segment export) | Caller-session settle or take back a manual payout (`withOperation`)        |
| admin      | `/api/admin/accounting/releases/payouts/by-hand/preview`          | Node.js (no `runtime` segment export) | Caller-session preview a manual payout (`withOperation`)                    |
| admin      | `/api/admin/accounting/processor-money`                           | Node.js (no `runtime` segment export) | Caller-session compare processor and book balances (`withOperation`)        |
| admin      | `/api/admin/accounting/reconciliation/evidence`                   | Node.js (no `runtime` segment export) | Caller-session changed bank rows, read and accept (`withOperation`)         |
| admin      | `/api/admin/accounting/close`                                     | Node.js (no `runtime` segment export) | Caller-session final close of a month, read and close (`withOperation`)     |
| admin      | `/api/admin/accounting/payout-destinations`                       | Node.js (no `runtime` segment export) | Caller-session read and link payout destinations (`withOperation`)          |
| admin      | `/api/admin/accounting/restrictions`                              | Node.js (no `runtime` segment export) | Caller-session donor restrictions, read (`withOperation`)                   |
| admin      | `/api/admin/accounting/restrictions/evidence`                     | Node.js (no `runtime` segment export) | Caller-session evidence for a release, read (`withOperation`)               |
| admin      | `/api/admin/accounting/restrictions/releases`                     | Node.js (no `runtime` segment export) | Caller-session release from restriction, posted (`withOperation`)           |
| admin      | `/api/admin/accounting/restrictions/releases/preview`             | Node.js (no `runtime` segment export) | Caller-session check of a release (`withOperation`)                         |
| admin      | `/api/admin/accounting/restrictions/reviews`                      | Node.js (no `runtime` segment export) | Caller-session reason not to release, recorded (`withOperation`)            |
| admin      | `/api/admin/accounting/entries`                                   | Node.js (no `runtime` segment export) | Caller-session entries of the books, read and post (`withOperation`)        |
| admin      | `/api/admin/accounting/entries/[entryId]`                         | Node.js (no `runtime` segment export) | Caller-session read of one entry (`withOperation`)                          |
| admin      | `/api/admin/accounting/entries/preview`                           | Node.js (no `runtime` segment export) | Caller-session check of an entry that stores nothing (`withOperation`)      |
| admin      | `/api/admin/accounting/fund-transfers`                            | Node.js (no `runtime` segment export) | Caller-session move of money between funds (`withOperation`)                |
| admin      | `/api/admin/accounting/fund-transfers/preview`                    | Node.js (no `runtime` segment export) | Caller-session check of a move between funds (`withOperation`)              |
| admin      | `/api/admin/accounting/reports`                                   | Node.js (no `runtime` segment export) | Caller-session figures of the reports (`withOperation`)                     |
| admin      | `/api/admin/accounting/reports/gaps`                              | Node.js (no `runtime` segment export) | Caller-session counts of what the books wait for (`withOperation`)          |
| admin      | `/api/admin/accounting/reports/lines`                             | Node.js (no `runtime` segment export) | Caller-session lines behind one figure (`withOperation`)                    |
| admin      | `/api/admin/accounting/payouts`                                   | Node.js (no `runtime` segment export) | Caller-session payouts of the processor, list (`withOperation`)             |
| admin      | `/api/admin/accounting/payouts/[payoutId]`                        | Node.js (no `runtime` segment export) | Caller-session read of what one payout is made of (`withOperation`)         |
| admin      | `/api/admin/accounting/periods`                                   | Node.js (no `runtime` segment export) | Caller-session months of the books, read and change (`withOperation`)       |
| admin      | `/api/admin/accounting/connection`                                | Node.js (no `runtime` segment export) | Caller-session outside company, read (`withOperation`)                      |
| admin      | `/api/admin/accounting/connection/changes`                        | Node.js (no `runtime` segment export) | Caller-session earlier and coming books, read (`withOperation`)             |
| admin      | `/api/admin/accounting/connection/begin`                          | Node.js (no `runtime` segment export) | Caller-session start of a provider sign-in (`withOperation`)                |
| admin      | `/api/admin/accounting/connection/confirm`                        | Node.js (no `runtime` segment export) | Caller-session confirmation of a company (`withOperation`)                  |
| admin      | `/api/admin/accounting/connection/quickbooks/callback`            | Node.js (no `runtime` segment export) | Caller-session return from QuickBooks (`withOperation`)                     |
| admin      | `/api/admin/accounting/connection/xero/callback`                  | Node.js (no `runtime` segment export) | Caller-session return from Xero (`withOperation`)                           |
| admin      | `/api/admin/agents`                                               | Node.js (no `runtime` segment export) | Caller-session agents, list and make (`withOperation`)                      |
| admin      | `/api/admin/agents/connections`                                   | Node.js (no `runtime` segment export) | Caller-session list of an agent’s programs (`withOperation`)                |
| admin      | `/api/admin/agents/connections/allow`                             | Node.js (no `runtime` segment export) | Caller-session permission for one program (`withOperation`)                 |
| admin      | `/api/admin/agents/connections/end`                               | Node.js (no `runtime` segment export) | Caller-session end of one connection (`withOperation`)                      |
| admin      | `/api/admin/agents/connections/refuse`                            | Node.js (no `runtime` segment export) | Caller-session refusal of a program’s request (`withOperation`)             |
| admin      | `/api/admin/agents/connections/start`                             | Node.js (no `runtime` segment export) | Caller-session look at a program’s request (`withOperation`)                |
| admin      | `/api/admin/agents/programs/end`                                  | Node.js (no `runtime` segment export) | Caller-session end of a program’s connections (`withOperation`)             |
| admin      | `/api/admin/agents/rights`                                        | Node.js (no `runtime` segment export) | Caller-session change of an agent’s rights (`withOperation`)                |
| admin      | `/api/admin/agents/stop`                                          | Node.js (no `runtime` segment export) | Caller-session stop of one agent (`withOperation`)                          |
| admin      | `/api/admin/agents/stop-all`                                      | Node.js (no `runtime` segment export) | Caller-session stop of every agent (`withOperation`)                        |
| admin      | `/api/admin/comments`                                             | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/comments/[commentId]`                                 | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/contribution-batches`                                 | Node.js (no `runtime` segment export) | Caller-session bulk receipt resend (`withOperation`)                        |
| admin      | `/api/admin/contributions`                                        | Node.js (no `runtime` segment export) | Caller-session contribution list (`withOperation`)                          |
| admin      | `/api/admin/contributions/approve`                                | Node.js (no `runtime` segment export) | Caller-token gift approve/post (`withOperation`)                            |
| admin      | `/api/admin/contributions/auto-posting`                           | Node.js (no `runtime` segment export) | Caller-token auto-posting setting (`withOperation`)                         |
| admin      | `/api/admin/contributions/deductibility`                          | Node.js (no `runtime` segment export) | Caller-token answer for one gift line (`withOperation`)                     |
| admin      | `/api/admin/contributions/large-gift-threshold`                   | Node.js (no `runtime` segment export) | Caller-token large-gift threshold setting (`withOperation`)                 |
| admin      | `/api/admin/contributions/reconcile`                              | Node.js (no `runtime` segment export) | Paid-gift reconciliation, selected staff session (`withOperation`)          |
| admin      | `/api/admin/contributions/resolve-hold`                           | Node.js (no `runtime` segment export) | Caller-token staged gift hold resolution (`withOperation`)                  |
| admin      | `/api/admin/contributions/review`                                 | Node.js (no `runtime` segment export) | Caller-token staged gift allocation review (`withOperation`)                |
| admin      | `/api/admin/contributions/summary`                                | Node.js (no `runtime` segment export) | Caller-session contribution summary (`withOperation`)                       |
| admin      | `/api/admin/field-accounts`                                       | Node.js (no `runtime` segment export) | Caller-session Field Accounts start status, read only (`withOperation`)     |
| admin      | `/api/admin/field-accounts/checks/repair`                         | Node.js (no `runtime` segment export) | Counts a gift that a check found missing, caller session                    |
| admin      | `/api/admin/field-accounts/checks`                                | Node.js (no `runtime` segment export) | What the checks of the Field Accounts found, read only, caller session      |
| admin      | `/api/admin/field-accounts/cycles`                                | Node.js (no `runtime` segment export) | Support cycles, the open and the closed ones, caller session                |
| admin      | `/api/admin/field-accounts/cycles/cadence`                        | Node.js (no `runtime` segment export) | How often support cycles end, caller session                                |
| admin      | `/api/admin/field-accounts/cycles/close`                          | Node.js (no `runtime` segment export) | The close of one support cycle, caller session                              |
| admin      | `/api/admin/field-accounts/cycles/statements`                     | Node.js (no `runtime` segment export) | What a closed cycle says for each account, caller session                   |
| admin      | `/api/admin/field-accounts/expense-program`                       | Node.js (no `runtime` segment export) | Caller-session Expense Program setup, read and change (`withOperation`)     |
| admin      | `/api/admin/field-accounts/expenses`                              | Node.js (no `runtime` segment export) | Sent expenses and the decision, caller session (`withOperation`)            |
| admin      | `/api/admin/field-accounts/people`                                | Node.js (no `runtime` segment export) | People on a Support Assignment and their access, caller session             |
| admin      | `/api/admin/field-accounts/publication`                           | Node.js (no `runtime` segment export) | Missionary publication choices, caller session (`withOperation`)            |
| admin      | `/api/admin/field-accounts/reimbursements`                        | Node.js (no `runtime` segment export) | What is owed and recorded payments, caller session (`withOperation`)        |
| admin      | `/api/admin/field-accounts/reimbursements/packages`               | Node.js (no `runtime` segment export) | Payment packages, read and prepare, caller session                          |
| admin      | `/api/admin/field-accounts/reimbursements/packages/download`      | Node.js (no `runtime` segment export) | One payment package as an audited CSV, caller session                       |
| admin      | `/api/admin/field-accounts/reimbursements/packages/release`       | Node.js (no `runtime` segment export) | The handoff of a package outside Asym, caller session                       |
| admin      | `/api/admin/field-accounts/support-assignments`                   | Node.js (no `runtime` segment export) | Caller-session Support Assignment list and create (`withOperation`)         |
| admin      | `/api/admin/field-accounts/support-sources`                       | Node.js (no `runtime` segment export) | Caller-session Support Source list and change (`withOperation`)             |
| admin      | `/api/admin/field-accounts/support-updates`                       | Node.js (no `runtime` segment export) | Who gets updates about a Support Assignment, read and change                |
| admin      | `/api/admin/recurring`                                            | Node.js (no `runtime` segment export) | Caller-token monthly gift list (`withOperation`)                            |
| admin      | `/api/admin/recurring/[groupId]/cancel`                           | Node.js (no `runtime` segment export) | Caller-token monthly gift staff cancel (`withOperation`)                    |
| admin      | `/api/admin/recurring/invoice-cases/[caseId]/adopt`               | Node.js (no `runtime` segment export) | Caller-token invoice case adoption (`withOperation`)                        |
| admin      | `/api/admin/recurring/follow-ups/[itemId]/close`                  | Node.js (no `runtime` segment export) | Caller-token monthly gift follow-up closing (`withOperation`)               |
| admin      | `/api/admin/crm/duplicates`                                       | Node.js (no `runtime` segment export) | Staff-only visible open duplicate pairs list                                |
| admin      | `/api/admin/crm/duplicates/[pairId]`                              | Node.js (no `runtime` segment export) | Staff-only read-only duplicate pair comparison                              |
| admin      | `/api/admin/crm/duplicates/scan`                                  | Node.js (no `runtime` segment export) | Staff-only duplicate search with counts only                                |
| admin      | `/api/admin/crm/imports`                                          | Node.js (no `runtime` segment export) | Caller-session first-import commands and batch reads                        |
| admin      | `/api/admin/crm/notes`                                            | Node.js (no `runtime` segment export) | Staff-only native CRM notes                                                 |
| admin      | `/api/admin/crm/parties`                                          | Node.js (no `runtime` segment export) | Staff party list under the selected assignment                              |
| admin      | `/api/admin/crm/parties/facets`                                   | Node.js (no `runtime` segment export) | Staff party filter options in the selected scope                            |
| admin      | `/api/admin/crm/parties/kind`                                     | Node.js (no `runtime` segment export) | Staff record final party kinds under the selected assignment                |
| admin      | `/api/admin/crm/records`                                          | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/crm/records/[recordId]`                               | Node.js (no `runtime` segment export) | Staff-only donor CRM detail                                                 |
| admin      | `/api/admin/crm/relationship-edges`                               | Node.js (no `runtime` segment export) | Staff session reads visible stored and derived relationships                |
| admin      | `/api/admin/crm/relationships`                                    | Node.js (no `runtime` segment export) | Staff-only native CRM relationships                                         |
| admin      | `/api/admin/crm/reports`                                          | Node.js (no `runtime` segment export) | Staff-only CRM reporting                                                    |
| admin      | `/api/admin/crm/reports/export`                                   | Node.js (no `runtime` segment export) | Audited CRM CSV export                                                      |
| admin      | `/api/admin/crm/search`                                           | Node.js (no `runtime` segment export) | Staff record search and recent records in the selected scope                |
| admin      | `/api/admin/crm/table-preferences`                                | Node.js (no `runtime` segment export) | Staff-only CRM view preferences                                             |
| admin      | `/api/admin/crm/table-preferences/tenant-default`                 | Node.js (no `runtime` segment export) | Audited CRM tenant default preferences                                      |
| admin      | `/api/admin/crm/table-preferences/views`                          | Node.js (no `runtime` segment export) | Built-in and personal CRM views                                             |
| admin      | `/api/admin/crm/table-preferences/views/[viewId]`                 | Node.js (no `runtime` segment export) | Personal CRM named view mutation                                            |
| admin      | `/api/admin/crm/tags`                                             | Node.js (no `runtime` segment export) | Staff-only tenant CRM tag options                                           |
| admin      | `/api/admin/crm/tasks`                                            | Node.js (no `runtime` segment export) | Staff CRM work queue over projected attention items (`withOperation`)       |
| admin      | `/api/admin/data-tools/import-kinds`                              | Node.js (no `runtime` segment export) | Caller-session offered import kinds (`withImportsOperation`)                |
| admin      | `/api/admin/data-tools/imports`                                   | Node.js (no `runtime` segment export) | Caller-session list and start of imports (`withImportsOperation`)           |
| admin      | `/api/admin/data-tools/remembered-mappings`                       | Node.js (no `runtime` segment export) | List, rename and retire remembered mappings (`withImportsOperation`)        |
| admin      | `/api/admin/data-tools/imports/[importId]`                        | Node.js (no `runtime` segment export) | Caller-session view of one import (`withImportsOperation`)                  |
| admin      | `/api/admin/data-tools/imports/[importId]/name`                   | Node.js (no `runtime` segment export) | Caller-session new name of an import (`withImportsOperation`)               |
| admin      | `/api/admin/data-tools/imports/[importId]/file`                   | Node.js (no `runtime` segment export) | Caller-session file of an import, in parts (`withImportsOperation`)         |
| admin      | `/api/admin/data-tools/imports/[importId]/file/letters`           | Node.js (no `runtime` segment export) | Caller-session answer on a file's letters (`withImportsOperation`)          |
| admin      | `/api/admin/data-tools/imports/[importId]/file/read`              | Node.js (no `runtime` segment export) | Caller-session new read of a file (`withImportsOperation`)                  |
| admin      | `/api/admin/data-tools/imports/[importId]/header-row`             | Node.js (no `runtime` segment export) | Caller-session header row, saved and confirmed (`withImportsOperation`)     |
| admin      | `/api/admin/data-tools/imports/[importId]/columns`                | Node.js (no `runtime` segment export) | Caller-session column choices, saved and confirmed (`withImportsOperation`) |
| admin      | `/api/admin/data-tools/imports/[importId]/values`                 | Node.js (no `runtime` segment export) | Save an option choice for a column (`withImportsOperation`)                 |
| admin      | `/api/admin/data-tools/imports/[importId]/mode`                   | Node.js (no `runtime` segment export) | Caller-session choice for one column (`withImportsOperation`)               |
| admin      | `/api/admin/data-tools/imports/[importId]/clear`                  | Node.js (no `runtime` segment export) | Caller-session Clear of one column's field (`withImportsOperation`)         |
| admin      | `/api/admin/data-tools/imports/[importId]/plan`                   | Node.js (no `runtime` segment export) | Caller-session check of the rows (`withImportsOperation`)                   |
| admin      | `/api/admin/data-tools/imports/[importId]/problems`               | Node.js (no `runtime` segment export) | Caller-session rows that need fixing (`withImportsOperation`)               |
| admin      | `/api/admin/data-tools/imports/[importId]/rows`                   | Node.js (no `runtime` segment export) | Caller-session rows of one review group (`withImportsOperation`)            |
| admin      | `/api/admin/data-tools/imports/[importId]/edits`                  | Node.js (no `runtime` segment export) | Caller-session problem cell corrections (`withImportsOperation`)            |
| admin      | `/api/admin/data-tools/imports/[importId]/download`               | Node.js (no `runtime` segment export) | Prepare-only file row workbook (`withImportsOperation`)                     |
| admin      | `/api/admin/data-tools/imports/[importId]/download-results`       | Node.js (no `runtime` segment export) | Results as a file, with the export right (`withImportsOperation`)           |
| admin      | `/api/admin/data-tools/imports/[importId]/decisions`              | Node.js (no `runtime` segment export) | Caller-session decision about rows (`withImportsOperation`)                 |
| admin      | `/api/admin/data-tools/imports/[importId]/confirm`                | Node.js (no `runtime` segment export) | Caller-session Confirm of an import (`withImportsOperation`)                |
| admin      | `/api/admin/data-tools/imports/[importId]/discard`                | Node.js (no `runtime` segment export) | Caller-session discard of a draft (`withImportsOperation`)                  |
| admin      | `/api/admin/data-tools/imports/[importId]/end`                    | Node.js (no `runtime` segment export) | Caller-session Cancel or Stop of an import (`withImportsOperation`)         |
| admin      | `/api/admin/data-tools/imports/[importId]/resume`                 | Node.js (no `runtime` segment export) | Caller-session resume of a stopped import (`withImportsOperation`)          |
| admin      | `/api/admin/data-tools/imports/[importId]/outcomes`               | Node.js (no `runtime` segment export) | Caller-session outcome of each row (`withImportsOperation`)                 |
| admin      | `/api/admin/data-tools/imports/[importId]/held-rows`              | Node.js (no `runtime` segment export) | Manage-only review of held rows (`withImportsOperation`)                    |
| admin      | `/api/admin/data-tools/legal-holds`                               | Node.js (no `runtime` segment export) | Caller-session list and start of Legal holds (`withImportsOperation`)       |
| admin      | `/api/admin/data-tools/legal-holds/[holdId]/release`              | Node.js (no `runtime` segment export) | Caller-session release of a Legal hold (`withImportsOperation`)             |
| admin      | `/api/admin/domains`                                              | Node.js (no `runtime` segment export) | Caller-token domain onboarding read and start (`withOperation`)             |
| admin      | `/api/admin/domains/activate`                                     | Node.js (no `runtime` segment export) | Caller-token domain activation with live proof and mail check               |
| admin      | `/api/admin/domains/cancel`                                       | Node.js (no `runtime` segment export) | Caller-token domain verification attempt cancellation                       |
| admin      | `/api/admin/domains/check`                                        | Node.js (no `runtime` segment export) | Caller-token domain DNS and signed-probe verification                       |
| admin      | `/api/admin/domains/home`                                         | Node.js (no `runtime` segment export) | Caller-token first home domain designation (`withOperation`)                |
| admin      | `/api/admin/eve/admin-memory`                                     | Node.js (no `runtime` segment export) | Owner-bound private Eve memory and history                                  |
| admin      | `/api/admin/eve/approval-budget`                                  | Node.js (no `runtime` segment export) | Audited trust-zone and hard-budget tracer                                   |
| admin      | `/api/admin/eve/engineering-monitors`                             | Node.js (no `runtime` segment export) | Safe engineering monitor status and findings                                |
| admin      | `/api/admin/eve/retention`                                        | Node.js (no `runtime` segment export) | Private replay artifacts, holds, and expiry                                 |
| admin      | `/api/admin/eve/governance`                                       | Node.js (no `runtime` segment export) | Eve governance, kill switches, and audit                                    |
| admin      | `/api/admin/eve/launch-readiness`                                 | Node.js (no `runtime` segment export) | Target-bound launch review and control                                      |
| admin      | `/api/admin/eve/launch-readiness/operators`                       | Node.js (no `runtime` segment export) | Platform operators the launch-permission grant accepts                      |
| admin      | `/api/admin/eve/model-policy`                                     | Node.js (no `runtime` segment export) | Permissioned Eve model-policy control plane                                 |
| admin      | `/api/admin/eve/notifications`                                    | Node.js (no `runtime` segment export) | Safe operator notification status and control                               |
| admin      | `/api/admin/funds`                                                | Node.js (no `runtime` segment export) | Caller-token fund directory (`withOperation`)                               |
| admin      | `/api/admin/locations`                                            | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/member-care/activity`                                 | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/attention`                                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/case-files`                               | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/case-files/[id]`                          | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/dashboard`                                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/directory`                                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/directory/[id]`                           | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/directory/[id]/emergency-access`          | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/directory/[id]/sealed-cases`              | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/emergency-access/[id]`                    | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/emergency-access/reviews`                 | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/emergency-access/reviews/[id]`            | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/goals`                                    | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/intakes`                                  | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/intakes/[id]`                             | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/intakes/[id]/case`                        | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/private-notes`                            | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/receiving`                                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/requirements`                             | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]`                        | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/entries`                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/files`                  | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/intakes`                | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/log`                    | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/people`                 | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/sealed-cases/[id]/take-over`              | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/member-care/thread`                                   | Node.js (no `runtime` segment export) | Caller token (`withOperation`, `care.access`)                               |
| admin      | `/api/admin/members/invitations`                                  | Node.js (no `runtime` segment export) | Request-scoped member invitation commands                                   |
| admin      | `/api/admin/members/invitations/[invitationId]/revoke`            | Node.js (no `runtime` segment export) | Request-scoped invitation revocation                                        |
| admin      | `/api/admin/members/member-care`                                  | Node.js (no `runtime` segment export) | Request-scoped change of the caller's own Member Care access                |
| admin      | `/api/admin/members/revoke`                                       | Node.js (no `runtime` segment export) | Request-scoped membership revocation                                        |
| admin      | `/api/admin/members/role`                                         | Node.js (no `runtime` segment export) | Request-scoped membership role change                                       |
| admin      | `/api/admin/mission-control/automations`                          | Node.js (no `runtime` segment export) | Mission Control automations, admin client                                   |
| admin      | `/api/admin/mission-control/needs-attention`                      | Node.js (no `runtime` segment export) | Caller-token Mission Control task attention dashboard (`withOperation`)     |
| admin      | `/api/admin/missionaries`                                         | Node.js (no `runtime` segment export) | Caller-token non-care missionary directory (`withOperation`)                |
| admin      | `/api/admin/organization-funds`                                   | Node.js (no `runtime` segment export) | Caller-token list of every fund, and create (`withOperation`)               |
| admin      | `/api/admin/organization-funds/[fundId]`                          | Node.js (no `runtime` segment export) | Caller-token organization fund edit (`withOperation`)                       |
| admin      | `/api/admin/organization-funds/[fundId]/close`                    | Node.js (no `runtime` segment export) | Caller-token close of any kind of fund (`withOperation`)                    |
| admin      | `/api/admin/organization-funds/[fundId]/deductibility`            | Node.js (no `runtime` segment export) | Caller-token fund deductibility answer (`withOperation`)                    |
| admin      | `/api/admin/organization-funds/[fundId]/visibility`               | Node.js (no `runtime` segment export) | Caller-token organization fund visibility (`withOperation`)                 |
| admin      | `/api/admin/organization-funds/deductibility-defaults`            | Node.js (no `runtime` segment export) | Caller-token deductibility defaults (`withOperation`)                       |
| admin      | `/api/admin/organization-funds/gifts`                             | Node.js (no `runtime` segment export) | Caller-token organization fund gift set (`withOperation`)                   |
| admin      | `/api/admin/organization-funds/shortcuts`                         | Node.js (no `runtime` segment export) | Caller-token organization fund shortcuts (`withOperation`)                  |
| admin      | `/api/admin/organization-funds/summary`                           | Node.js (no `runtime` segment export) | Caller-token organization fund figures (`withOperation`)                    |
| admin      | `/api/admin/payment-accounts`                                     | Node.js (no `runtime` segment export) | Caller-token Stripe Connect onboarding (`withOperation`)                    |
| admin      | `/api/admin/payment-accounts/card-fee`                            | Node.js (no `runtime` segment export) | Caller-token card processing fee setting (`withOperation`)                  |
| admin      | `/api/admin/payment-accounts/missionary-statement`                | Node.js (no `runtime` segment export) | Caller-token words before a missionary gift (`withOperation`)               |
| admin      | `/api/admin/payment-accounts/tax-id`                              | Node.js (no `runtime` segment export) | Caller-token legal entity tax ID (`withOperation`)                          |
| admin      | `/api/admin/payment-accounts/tax-time-zone`                       | Node.js (no `runtime` segment export) | Caller-token legal entity tax time zone (`withOperation`)                   |
| admin      | `/api/admin/posts`                                                | Node.js (no `runtime` segment export) | Request-scoped reads; `staff_post_authors` RPC names authors                |
| admin      | `/api/admin/posts/[postId]`                                       | Node.js (no `runtime` segment export) | Request-scoped reads; `staff_post_authors` RPC names authors                |
| admin      | `/api/admin/posts/[postId]/review`                                | Node.js (no `runtime` segment export) | Request-scoped review command (updates.review)                              |
| admin      | `/api/admin/profile-revisions`                                    | Node.js (no `runtime` segment export) | Request-scoped profile revision review (`updates.review`)                   |
| admin      | `/api/admin/publication-policies`                                 | Node.js (no `runtime` segment export) | Request-scoped publication policy (staff)                                   |
| admin      | `/api/admin/publication-reach-default`                            | Node.js (no `runtime` segment export) | Request-scoped organization publication reach default                       |
| admin      | `/api/admin/resource-library`                                     | Node.js (no `runtime` segment export) | Caller-session resource library: the curator's list                         |
| admin      | `/api/admin/resource-library/[resourceId]`                        | Node.js (no `runtime` segment export) | Caller-session resource: draft, publish, withdraw                           |
| admin      | `/api/admin/sites`                                                | Node.js (no `runtime` segment export) | Caller-token Sites read and create (`withOperation`)                        |
| admin      | `/api/admin/sites/brand`                                          | Node.js (no `runtime` segment export) | Caller-token donor account name (`withOperation`)                           |
| admin      | `/api/admin/sites/identity`                                       | Node.js (no `runtime` segment export) | Caller-token Site identity and footer credit (`withOperation`)              |
| admin      | `/api/admin/sites/status`                                         | Node.js (no `runtime` segment export) | Caller-token Site status (`withOperation`)                                  |
| admin      | `/api/admin/starting-guide`                                       | Node.js (no `runtime` segment export) | Caller-session starting guide: draft, publish, disable                      |
| admin      | `/api/admin/staff-session/password`                               | Node.js (no `runtime` segment export) | Current-password proof for a live staff session in its organization         |
| admin      | `/api/admin/source-codes`                                         | Node.js (no `runtime` segment export) | Caller-token giving source codes (`withOperation`)                          |
| admin      | `/api/admin/support-access`                                       | Node.js (no `runtime` segment export) | Asym support access to the organization, for its administrators             |
| admin      | `/api/admin/support-access/[grantId]/end`                         | Node.js (no `runtime` segment export) | An administrator ends one Asym support access early                         |
| admin      | `/api/admin/support`                                              | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/support/address-setups`                               | Node.js (no `runtime` segment export) | Caller-session setups of Support addresses: the list, and save              |
| admin      | `/api/admin/support/address-setups/[id]`                          | Node.js (no `runtime` segment export) | Caller-session setup of a Support address: what its page shows              |
| admin      | `/api/admin/support/address-setups/[id]/activate`                 | Node.js (no `runtime` segment export) | Setup step (tenant administrator); then asks to let in waiting mail         |
| admin      | `/api/admin/support/address-setups/[id]/cancel`                   | Node.js (no `runtime` segment export) | Setup step (tenant administrator)                                           |
| admin      | `/api/admin/support/address-setups/[id]/confirmation`             | Node.js (no `runtime` segment export) | Caller-session read of the mail service's code (tenant administrator)       |
| admin      | `/api/admin/support/address-setups/[id]/older-mail`               | Node.js (no `runtime` segment export) | Setup step (tenant administrator); then asks to let in waiting mail         |
| admin      | `/api/admin/support/address-setups/[id]/register`                 | Node.js (no `runtime` segment export) | Setup step (tenant administrator)                                           |
| admin      | `/api/admin/support/address-setups/[id]/review`                   | Node.js (no `runtime` segment export) | Caller-session review before activation: what is missing, what waits        |
| admin      | `/api/admin/support/agents`                                       | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/automation-rules`                             | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/automation-rules/[id]`                        | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/business-hours`                               | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/business-hours/[id]`                          | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/canned-responses`                             | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/canned-responses/[id]`                        | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations`                                | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]`                           | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/assign`                    | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/email-reply`               | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/labels`                    | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/messages`                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/notes`                     | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/priority`                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/replies`                   | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/run-macro`                 | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/snooze`                    | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/status`                    | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/[id]/transfer`                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/conversations/unassigned`                     | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/counts`                                       | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/held-mail`                                    | Node.js (no `runtime` segment export) | Caller-session counts of the mail Support keeps (tenant administrator)      |
| admin      | `/api/admin/support/inbox-settings`                               | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/inboxes`                                      | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/inboxes/[id]/cover`                           | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/inboxes/[id]/moves`                           | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/inboxes/cover`                                | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/labels`                                       | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/labels/[id]`                                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/macros`                                       | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/macros/[id]`                                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/notification-preferences`                     | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/reports`                                      | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/reports/export`                               | Node.js (no `runtime` segment export) | Governed Support Hub report export (`withOperation`, audited)               |
| admin      | `/api/admin/support/requests`                                     | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/saved-views`                                  | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/saved-views/[id]`                             | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/signatures`                                   | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/signatures/[id]`                              | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/sla-policies`                                 | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/sla-policies/[id]`                            | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/teams`                                        | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/teams/[id]`                                   | Node.js (no `runtime` segment export) | Support hub adapter                                                         |
| admin      | `/api/admin/support/tickets`                                      | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/support/tickets/[id]`                                 | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/admin/support-hub/conversations/bulk-move`                  | Node.js (no `runtime` segment export) | Bulk move, work claims, item audit                                          |
| admin      | `/api/admin/support-hub/conversations/bulk-move/retry`            | Node.js (no `runtime` segment export) | Retry failed bulk-move items                                                |
| admin      | `/api/admin/support-hub/conversations/move`                       | Node.js (no `runtime` segment export) | Audited conversation move                                                   |
| admin      | `/api/admin/support-hub/inbound/retry`                            | Node.js (no `runtime` segment export) | Inbound email retry, work claims, ledger                                    |
| admin      | `/api/admin/support-hub/inbound/routes`                           | Node.js (no `runtime` segment export) | Saved inbound routes, save-and-continue                                     |
| admin      | `/api/admin/support-hub/inbound/routes/[routeId]`                 | Node.js (no `runtime` segment export) | Tenant route management, audit                                              |
| admin      | `/api/admin/worker-clearance`                                     | Node.js (no `runtime` segment export) | Read staff role clearance for this organization                             |
| admin      | `/api/admin/worker-clearance/access`                              | Node.js (no `runtime` segment export) | List requests and active worker identity grants                             |
| admin      | `/api/admin/worker-clearance/access/[grantId]`                    | Node.js (no `runtime` segment export) | Revoke a specific identity grant                                            |
| admin      | `/api/admin/worker-clearance/access/[grantId]/decision`           | Node.js (no `runtime` segment export) | Decide a worker identity access request                                     |
| admin      | `/api/admin/worker-clearance/access/[grantId]/review`             | Node.js (no `runtime` segment export) | Record the review of emergency access                                       |
| admin      | `/api/admin/worker-clearance/audit`                               | Node.js (no `runtime` segment export) | Read the audit trail for a worker identity grant                            |
| admin      | `/api/admin/worker-clearance/roles`                               | Node.js (no `runtime` segment export) | Change staff role clearance with fresh proof                                |
| admin      | `/api/admin/worker-clearance/workers/[partyId]/emergency`         | Node.js (no `runtime` segment export) | Record emergency access to this worker                                      |
| admin      | `/api/admin/worker-clearance/workers/[partyId]/request`           | Node.js (no `runtime` segment export) | Request time-limited access to this worker                                  |
| admin      | `/api/admin/worker-clearance/workers/[partyId]/reveal`            | Node.js (no `runtime` segment export) | Check current access and record an identity read                            |
| admin      | `/api/admin/worker-country-risk`                                  | Node.js (no `runtime` segment export) | Read the country-risk policy and its reviews; change country levels         |
| admin      | `/api/admin/worker-country-risk/adopt`                            | Node.js (no `runtime` segment export) | Adopt one version of an offered country list                                |
| admin      | `/api/admin/worker-country-risk/reviews/[reviewId]/keep`          | Node.js (no `runtime` segment export) | Keep a worker's level and close its review                                  |
| admin      | `/api/admin/worker-country-risk/workers`                          | Node.js (no `runtime` segment export) | Create a worker with the country they are assessed by                       |
| admin      | `/api/admin/worker-country-risk/workers/[partyId]/country`        | Node.js (no `runtime` segment export) | Record the country a worker is assessed by                                  |
| admin      | `/api/admin/worker-country-risk/workers/[partyId]/country/reveal` | Node.js (no `runtime` segment export) | Check clearance and record a read of the country                            |
| admin      | `/api/admin/worker-country-risk/workers/[partyId]/lower`          | Node.js (no `runtime` segment export) | Lower protection with the worker's recorded agreement                       |
| admin      | `/api/admin/workers`                                              | Node.js (no `runtime` segment export) | Request-scoped worker directory (staff)                                     |
| admin      | `/api/admin/workers/[assignmentId]`                               | Node.js (no `runtime` segment export) | Request-scoped worker record (staff)                                        |
| admin      | `/api/admin/workers/[assignmentId]/confirm`                       | Node.js (no `runtime` segment export) | Request-scoped worker safety command                                        |
| admin      | `/api/admin/workers/[assignmentId]/invite`                        | Node.js (no `runtime` segment export) | Request-scoped worker invitation (sign-in link)                             |
| admin      | `/api/admin/workers/[assignmentId]/lift`                          | Node.js (no `runtime` segment export) | Request-scoped worker safety command                                        |
| admin      | `/api/admin/workers/[assignmentId]/restrict`                      | Node.js (no `runtime` segment export) | Request-scoped worker safety command                                        |
| admin      | `/api/admin/workers/[assignmentId]/restrict/preview`              | Node.js (no `runtime` segment export) | Request-scoped list of live pages a restriction would take down             |
| admin      | `/api/admin/workers/[assignmentId]/reveal`                        | Node.js (no `runtime` segment export) | Request-scoped audited legal-identity reveal                                |
| admin      | `/api/admin/workers/[assignmentId]/update-readers`                | Node.js (no `runtime` segment export) | Request-scoped readers of a worker's partners-only updates, and removal     |
| admin      | `/api/admin/workers/[assignmentId]/withdrawn-pages`               | Node.js (no `runtime` segment export) | Request-scoped list of pages a restriction took down                        |
| admin      | `/api/admin/workers/alias-warnings`                               | Node.js (no `runtime` segment export) | Request-scoped alias warnings (Restrict publication)                        |
| admin      | `/api/admin/workers/fund-names`                                   | Node.js (no `runtime` segment export) | Request-scoped fund names to review (Restrict publication)                  |
| admin      | `/api/admin/workers/legal-entities`                               | Node.js (no `runtime` segment export) | Request-scoped legal entities for Add worker                                |
| admin      | `/api/admin/workers/unreviewed-count`                             | Node.js (no `runtime` segment export) | Request-scoped unreviewed worker count (staff)                              |
| admin      | `/api/admin/workflows/notification-policy`                        | Node.js (no `runtime` segment export) | Tenant notification overrides                                               |
| admin      | `/api/admin/workflows/summaries`                                  | Node.js (no `runtime` segment export) | Workflow run summaries, notification policy                                 |
| admin      | `/api/admin/users`                                                | Node.js (no `runtime` segment export) | Request-scoped member directory RPC                                         |
| admin      | `/api/assignment`                                                 | Node.js (no `runtime` segment export) | Whether the page's own assignment is live, asked by open pages              |
| admin      | `/api/auth/account-closure`                                       | Node.js (no `runtime` segment export) | Check availability or close the signed-in account with fresh proof          |
| admin      | `/api/auth/account-closure/code`                                  | Node.js (no `runtime` segment export) | Send a closure code to the signed-in login’s own mailbox                    |
| admin      | `/api/auth/account-closure/proof`                                 | Node.js (no `runtime` segment export) | Verify the closure code for the requesting session                          |
| admin      | `/api/auth/activity`                                              | Node.js (no `runtime` segment export) | Staff idle limit: POST is the activity signal, GET reads the deadlines      |
| admin      | `/api/auth/demo-account`                                          | Node.js (no `runtime` segment export) | Demo auth server action                                                     |
| admin      | `/api/auth/email-change`                                          | Node.js (no `runtime` segment export) | With the switch on, asks for both links of a change of sign-in e-mail       |
| admin      | `/api/auth/password`                                              | Node.js (no `runtime` segment export) | Core's password change and recovery save                                    |
| admin      | `/api/auth/recovery`                                              | Node.js (no `runtime` segment export) | With the switch on, asks for a recovery link on the organization's name     |
| admin      | `/auth/link/[selector]`                                           | Node.js (no `runtime` segment export) | The protected-action doorway (renders per request)                          |
| admin      | `/api/auth/session`                                               | Node.js (no `runtime` segment export) | Signed-in user and own profile for the browser, no token                    |
| admin      | `/api/auth/sign-in`                                               | Node.js (no `runtime` segment export) | Core's sign-in, with its limits                                             |
| admin      | `/api/auth/signout`                                               | Node.js (no `runtime` segment export) | Auth/session cleanup                                                        |
| admin      | `/api/cms/media/abandon`                                          | Node.js (no `runtime` segment export) | Uploader stops a pending library image                                      |
| admin      | `/api/cms/media/contain`                                          | Node.js (no `runtime` segment export) | Staff media asset safety containment command                                |
| admin      | `/api/cms/media/delete`                                           | Node.js (no `runtime` segment export) | Staff media asset tombstone command                                         |
| admin      | `/api/cms/media/finalize`                                         | Node.js (no `runtime` segment export) | Staff media sanitization and custody finalize                               |
| admin      | `/api/cms/media/start`                                            | Node.js (no `runtime` segment export) | Start or resume a library image with the same upload key                    |
| admin      | `/api/cms/media/status`                                           | Node.js (no `runtime` segment export) | Read the uploader’s own receipts and check for staged files                 |
| admin      | `/api/csp-report`                                                 | Node.js (no `runtime` segment export) | Content policy reports: one bounded log line, stores nothing                |
| admin      | `/api/email/connect`                                              | Node.js (no `runtime` segment export) | Resend admin integration                                                    |
| admin      | `/api/email/assets/upload`                                        | Node.js (no `runtime` segment export) | Email Studio asset upload                                                   |
| admin      | `/api/email/test-send`                                            | Node.js (no `runtime` segment export) | Resend admin integration                                                    |
| admin      | `/api/email/receiving`                                            | Node.js (no `runtime` segment export) | How an organization's own receiving stands (tenant administrator)           |
| admin      | `/api/email/receiving/change`                                     | Node.js (no `runtime` segment export) | Pauses, resumes, moves or ends receiving (tenant administrator)             |
| admin      | `/api/email/receiving/check`                                      | Node.js (no `runtime` segment export) | Asks Resend about the whole receiving connection (administrator)            |
| admin      | `/api/email/receiving/domains/check`                              | Node.js (no `runtime` segment export) | Asks Resend again about one receiving domain (tenant administrator)         |
| admin      | `/api/email/receiving/key`                                        | Node.js (no `runtime` segment export) | Stores a receiving key for the next check (tenant administrator)            |
| admin      | `/api/email/reply-destinations`                                   | Node.js (no `runtime` segment export) | Proved mailboxes and the tests of a reply address (`withOperation`)         |
| admin      | `/api/email/reply-destinations/mailbox-checks`                    | Node.js (no `runtime` segment export) | Mails a code to a mailbox outside Asym, fresh password                      |
| admin      | `/api/email/reply-destinations/mailbox-checks/[id]/confirm`       | Node.js (no `runtime` segment export) | Takes the code that was mailed, fresh password                              |
| admin      | `/api/email/reply-destinations/route-checks`                      | Node.js (no `runtime` segment export) | Mails the test message for a public address, fresh password                 |
| admin      | `/api/email/reply-destinations/route-checks/[id]/accept`          | Node.js (no `runtime` segment export) | Accepts a tested public address, fresh password                             |
| admin      | `/api/email/templates`                                            | Node.js (no `runtime` segment export) | Email Studio template store                                                 |
| admin      | `/api/email/templates/[templateId]`                               | Node.js (no `runtime` segment export) | Email Studio template store                                                 |
| admin      | `/api/email/templates/[templateId]/duplicate`                     | Node.js (no `runtime` segment export) | Email Studio template store                                                 |
| admin      | `/api/email/templates/[templateId]/export`                        | Node.js (no `runtime` segment export) | Email Studio template export                                                |
| admin      | `/api/email/templates/[templateId]/test-send`                     | Node.js (no `runtime` segment export) | Email Studio template test-send                                             |
| admin      | `/api/email/templates/[templateId]/versions`                      | Node.js (no `runtime` segment export) | Email Studio template versions                                              |
| admin      | `/api/email/templates/[templateId]/versions/[version]/restore`    | Node.js (no `runtime` segment export) | Email Studio version restore                                                |
| admin      | `/api/email/templates/test-send`                                  | Node.js (no `runtime` segment export) | Email Studio draft test-send                                                |
| admin      | `/api/email/webhooks/resend`                                      | Node.js (no `runtime` segment export) | Resend webhook handling                                                     |
| admin      | `/api/email/webhooks/resend/connection`                           | Node.js (no `runtime` segment export) | Signed calls from an organization's own Resend account                      |
| admin      | `/api/health`                                                     | Node.js (no `runtime` segment export) | Shared release-health probe                                                 |
| admin      | `/api/health/db`                                                  | Node.js (no `runtime` segment export) | Database health probe                                                       |
| admin      | `/api/health/migrations`                                          | Node.js (no `runtime` segment export) | Migration-head check for the release job                                    |
| admin      | `/api/inngest`                                                    | Node.js (no `runtime` segment export) | Inngest workflow function serving                                           |
| admin      | `/api/invitations/accept`                                         | Node.js (no `runtime` segment export) | Caller-token pre-membership invitation accept                               |
| admin      | `/api/media/[assetId]`                                            | Node.js (no `runtime` segment export) | Signed-in staff bounded media variant delivery                              |
| admin      | `/api/missionaries/[id]/metrics`                                  | Node.js (no `runtime` segment export) | Admin client                                                                |
| admin      | `/api/monitoring`                                                 | Node.js (no `runtime` segment export) | Error tunnel to the one configured Sentry project, at most 2 MiB            |
| admin      | `/api/operator/support-access`                                    | Node.js (no `runtime` segment export) | AAL2 operator open support grants and opening one (`OPERATIONS_NAMES`)      |
| admin      | `/api/operator/support-access/[grantId]/[resource]`               | Node.js (no `runtime` segment export) | AAL2 operator read of one allowed resource under a grant                    |
| admin      | `/api/operator/support-access/[grantId]/end`                      | Node.js (no `runtime` segment export) | AAL2 operator early end of a support grant (`OPERATIONS_NAMES`)             |
| admin      | `/api/operator/tenants`                                           | Node.js (no `runtime` segment export) | AAL2 operator list of organizations with their status (`OPERATIONS_NAMES`)  |
| admin      | `/api/operator/core-handoff`                                      | Node.js (no `runtime` segment export) | AAL2 operator Core-host first-admin and recovery handoff links              |
| admin      | `/api/operator/domains`                                           | Node.js (no `runtime` segment export) | AAL2 operator domain onboarding read and first TXT (`OPERATIONS_NAMES`)     |
| admin      | `/api/operator/domains/attach`                                    | Node.js (no `runtime` segment export) | AAL2 operator manual attachment record (`OPERATIONS_NAMES`)                 |
| admin      | `/api/operator/domains/check`                                     | Node.js (no `runtime` segment export) | AAL2 operator proof and `/admin/login` check (`OPERATIONS_NAMES`)           |
| admin      | `/api/operator/domains/first-home`                                | Node.js (no `runtime` segment export) | AAL2 operator first-home designation (`OPERATIONS_NAMES`)                   |
| admin      | `/api/operator/history`                                           | Node.js (no `runtime` segment export) | Platform operator history, read on the server at aal2                       |
| admin      | `/api/operator/mfa`                                               | Node.js (no `runtime` segment export) | Platform operator second-factor state, read on the server                   |
| admin      | `/api/operator/mfa/enrol`                                         | Node.js (no `runtime` segment export) | Platform operator TOTP enrolment; the key is answered uncached              |
| admin      | `/api/operator/mfa/remove`                                        | Node.js (no `runtime` segment export) | Removes a platform operator's factor on the server                          |
| admin      | `/api/operator/mfa/verify`                                        | Node.js (no `runtime` segment export) | Operator code check, one provider call under Core's limit                   |
| admin      | `/api/operator/tenants/[tenantId]/status`                         | Node.js (no `runtime` segment export) | AAL2 operator tenant lifecycle status transition (`OPERATIONS_NAMES`)       |
| admin      | `/api/pdf-templates`                                              | Node.js (no `runtime` segment export) | PDF Studio template store                                                   |
| admin      | `/api/pdf-templates/[templateId]`                                 | Node.js (no `runtime` segment export) | PDF Studio template store                                                   |
| admin      | `/api/pdf-templates/native/migration-report`                      | Node.js (no `runtime` segment export) | Native PDF Studio migration report                                          |
| admin      | `/api/pdf-templates/native/preview`                               | Node.js (no `runtime` segment export) | Native PDF Studio browser preview                                           |
| admin      | `/api/pdf-templates/native/render`                                | Node.js (no `runtime` segment export) | Native PDF Studio server render adapter                                     |
| admin      | `/api/playwright-ready`                                           | Node.js (no `runtime` segment export) | DB-independent Playwright readiness probe                                   |
| admin      | `/api/upload/editor-image`                                        | Node.js (no `runtime` segment export) | Shared editor-image upload, request-scoped client                           |
| admin      | `/api/webhooks/stripe-connect`                                    | Node.js (no `runtime` segment export) | Connected-accounts Stripe webhook (`W8-R10`), admin client                  |
| admin      | `/api/webhooks/stripe-payment-events`                             | Node.js (no `runtime` segment export) | Connected accounts payment events (`W8-R39`), admin client                  |
| donor      | `/api/[...slug]`                                                  | Node.js (no `runtime` segment export) | Reserved-address miss: `404`, `no-store`, reads nothing                     |
| donor      | `/api/account/claim`                                              | Node.js (no `runtime` segment export) | Requests a mailed giving-history link for the login and its entry Site      |
| donor      | `/api/assignment`                                                 | Node.js (no `runtime` segment export) | Whether the page's own assignment is live, asked by held pages              |
| donor      | `/api/auth/account-closure`                                       | Node.js (no `runtime` segment export) | Check availability or close the signed-in account with fresh proof          |
| donor      | `/api/auth/account-closure/code`                                  | Node.js (no `runtime` segment export) | Send a closure code to the signed-in login’s own mailbox                    |
| donor      | `/api/auth/account-closure/proof`                                 | Node.js (no `runtime` segment export) | Verify the closure code for the requesting session                          |
| donor      | `/api/auth/activity`                                              | Node.js (no `runtime` segment export) | Staff idle limit: POST is the activity signal, GET reads the deadlines      |
| donor      | `/api/auth/demo-account`                                          | Node.js (no `runtime` segment export) | Demo auth server action                                                     |
| donor      | `/api/auth/email-change`                                          | Node.js (no `runtime` segment export) | With the switch on, asks for both links of a change of sign-in e-mail       |
| donor      | `/api/auth/other-sessions`                                        | Node.js (no `runtime` segment export) | Signs out the person's other sessions on the server                         |
| donor      | `/api/auth/password`                                              | Node.js (no `runtime` segment export) | Core's password change and recovery save                                    |
| donor      | `/api/auth/recovery`                                              | Node.js (no `runtime` segment export) | With the switch on, asks for a recovery link on the organization's name     |
| donor      | `/api/auth/account-address`                                       | Node.js (no `runtime` segment export) | On the shared address, mails a person their donor account addresses         |
| donor      | `/api/auth/registration`                                          | Node.js (no `runtime` segment export) | With the switch on, asks for a registration link with the address alone     |
| donor      | `/auth/link/[selector]`                                           | Node.js (no `runtime` segment export) | The protected-action doorway (renders per request)                          |
| donor      | `/auth/hand-off`                                                  | Node.js (no `runtime` segment export) | Binds the website's entry Site on Core's donor name, anon client            |
| donor      | `/api/auth/session`                                               | Node.js (no `runtime` segment export) | Signed-in user and own profile for the browser, no token                    |
| donor      | `/api/auth/sign-in`                                               | Node.js (no `runtime` segment export) | Core's sign-in, with its limits                                             |
| donor      | `/api/auth/sign-in-code`                                          | Node.js (no `runtime` segment export) | On an organization's donor address, signs in with the mailed code           |
| donor      | `/api/auth/sign-in-link`                                          | Node.js (no `runtime` segment export) | On an organization's donor address, asks for the sign-in mail               |
| donor      | `/api/auth/signout`                                               | Node.js (no `runtime` segment export) | Auth/session cleanup                                                        |
| donor      | `/api/checkout/config`                                            | Node.js (no `runtime` segment export) | Giving config (`W8-R18`) or the state of one payment, service client        |
| donor      | `/api/checkout/restart`                                           | Node.js (no `runtime` segment export) | Own stopped monthly gift, what the checkout suggests, service client        |
| donor      | `/api/csp-report`                                                 | Node.js (no `runtime` segment export) | Content policy reports: one bounded log line, stores nothing                |
| donor      | `/api/donate`                                                     | Node.js (no `runtime` segment export) | Stripe SDK, admin client                                                    |
| donor      | `/api/donate/recurring`                                           | Node.js (no `runtime` segment export) | Monthly gift intake, admin client, Stripe invoice                           |
| donor      | `/api/donations`                                                  | Node.js (no `runtime` segment export) | Admin client                                                                |
| donor      | `/api/donor/billing-portal`                                       | Node.js (no `runtime` segment export) | Stripe Billing Portal, admin client                                         |
| donor      | `/api/donor/feed-preferences`                                     | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| donor      | `/api/donor/payment-methods`                                      | Node.js (no `runtime` segment export) | Saved Stripe cards, admin client                                            |
| donor      | `/api/donor/portal`                                               | Node.js (no `runtime` segment export) | Donor self-service BFF, admin client                                        |
| donor      | `/api/donor/receipt-files/[postedGiftId]`                         | Node.js (no `runtime` segment export) | Owned donor stored receipt file, admin client                               |
| donor      | `/api/donor/recurring`                                            | Node.js (no `runtime` segment export) | Own monthly gifts, session client                                           |
| donor      | `/api/donor/recurring/[groupId]/amount`                           | Node.js (no `runtime` segment export) | Own monthly gift amount change, session client                              |
| donor      | `/api/donor/recurring/[groupId]/cancel`                           | Node.js (no `runtime` segment export) | Own monthly gift stop, session client                                       |
| donor      | `/api/donor/recurring/[groupId]/destination`                      | Node.js (no `runtime` segment export) | Own monthly gift destination change and its review, session client          |
| donor      | `/api/donor/recurring/[groupId]/destinations`                     | Node.js (no `runtime` segment export) | Open destinations for an own monthly gift, session client                   |
| donor      | `/api/donor/recurring/[groupId]/end-line`                         | Node.js (no `runtime` segment export) | End of one part of an own monthly gift and its review, session client       |
| donor      | `/api/donor/recurring/[groupId]/last-date`                        | Node.js (no `runtime` segment export) | Last date of one part of an own monthly gift and its review, session client |
| donor      | `/api/donor/recurring/[groupId]/next-date`                        | Node.js (no `runtime` segment export) | Own monthly gift date change and its review, session client                 |
| donor      | `/api/donor/recurring/[groupId]/pause`                            | Node.js (no `runtime` segment export) | Own monthly gift pause and its review, session client                       |
| donor      | `/api/donor/recurring/[groupId]/payment-method/confirm`           | Node.js (no `runtime` segment export) | Own monthly gift card change, Stripe SetupIntent, session client            |
| donor      | `/api/donor/recurring/[groupId]/payment-method/setup`             | Node.js (no `runtime` segment export) | Own monthly gift card setup, Stripe SetupIntent, session client             |
| donor      | `/api/donor/recurring/[groupId]/proof`                            | Node.js (no `runtime` segment export) | Own monthly gift mailbox proof request, session client                      |
| donor      | `/api/donor/recurring/[groupId]/resume`                           | Node.js (no `runtime` segment export) | Own monthly gift resume and its review, session client                      |
| donor      | `/api/donor/recurring/[groupId]/skip`                             | Node.js (no `runtime` segment export) | Own monthly gift skip, session client                                       |
| donor      | `/api/donor/statements/[year]`                                    | Node.js (no `runtime` segment export) | Owned donor statement download                                              |
| donor      | `/api/donor/suspended/recurring`                                  | Node.js (no `runtime` segment export) | Own live monthly gifts, organization suspended, session client              |
| donor      | `/api/donor/suspended/recurring/[groupId]/cancel`                 | Node.js (no `runtime` segment export) | Own monthly gift stop, organization suspended, session client               |
| donor      | `/api/health`                                                     | Node.js (no `runtime` segment export) | Shared release-health probe                                                 |
| donor      | `/api/health/migrations`                                          | Node.js (no `runtime` segment export) | Migration-head check for the release job                                    |
| donor      | `/api/mcp`                                                        | Node.js (no `runtime` segment export) | The agents’ endpoint, reads only; `404` while switched off                  |
| donor      | `/api/media/[assetId]`                                            | Node.js (no `runtime` segment export) | Signed-in staff bounded media variant delivery                              |
| donor      | `/api/monitoring`                                                 | Node.js (no `runtime` segment export) | Error tunnel to the one configured Sentry project, at most 2 MiB            |
| donor      | `/api/playwright-ready`                                           | Node.js (no `runtime` segment export) | DB-independent Playwright readiness probe                                   |
| donor      | `/api/posts`                                                      | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| donor      | `/api/posts/[postId]/comments`                                    | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| donor      | `/api/posts/[postId]/like`                                        | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| donor      | `/api/posts/[postId]/prayer`                                      | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| donor      | `/api/profile`                                                    | Node.js (no `runtime` segment export) | Service role; selected-assignment missionary RPCs                           |
| donor      | `/api/upload/image`                                               | Node.js (no `runtime` segment export) | Shared profile-photo upload, request-scoped client                          |
| missionary | `/api/assignment`                                                 | Node.js (no `runtime` segment export) | Whether the page's own assignment is live, asked by open pages              |
| missionary | `/api/auth/account-closure`                                       | Node.js (no `runtime` segment export) | Check availability or close the signed-in account with fresh proof          |
| missionary | `/api/auth/account-closure/code`                                  | Node.js (no `runtime` segment export) | Send a closure code to the signed-in login’s own mailbox                    |
| missionary | `/api/auth/account-closure/proof`                                 | Node.js (no `runtime` segment export) | Verify the closure code for the requesting session                          |
| missionary | `/api/auth/activity`                                              | Node.js (no `runtime` segment export) | Staff idle limit: POST is the activity signal, GET reads the deadlines      |
| missionary | `/api/auth/demo-account`                                          | Node.js (no `runtime` segment export) | Demo auth server action                                                     |
| missionary | `/api/auth/email-change`                                          | Node.js (no `runtime` segment export) | With the switch on, asks for both links of a change of sign-in e-mail       |
| missionary | `/api/auth/other-sessions`                                        | Node.js (no `runtime` segment export) | Signs out the person's other sessions on the server                         |
| missionary | `/api/auth/password`                                              | Node.js (no `runtime` segment export) | Core's password change and recovery save                                    |
| missionary | `/api/auth/recovery`                                              | Node.js (no `runtime` segment export) | With the switch on, asks for a recovery link on the organization's name     |
| missionary | `/auth/link/[selector]`                                           | Node.js (no `runtime` segment export) | The protected-action doorway (renders per request)                          |
| missionary | `/api/auth/session`                                               | Node.js (no `runtime` segment export) | Signed-in user and own profile for the browser, no token                    |
| missionary | `/api/auth/sign-in`                                               | Node.js (no `runtime` segment export) | Core's sign-in, with its limits                                             |
| missionary | `/api/auth/signout`                                               | Node.js (no `runtime` segment export) | Auth/session cleanup                                                        |
| missionary | `/api/csp-report`                                                 | Node.js (no `runtime` segment export) | Content policy reports: one bounded log line, stores nothing                |
| missionary | `/api/follower-requests`                                          | Node.js (no `runtime` segment export) | Selected missionary RPC, service-role client                                |
| missionary | `/api/follower-requests/[requestId]`                              | Node.js (no `runtime` segment export) | Selected missionary RPC, service-role client                                |
| missionary | `/api/health`                                                     | Node.js (no `runtime` segment export) | Shared release-health probe                                                 |
| missionary | `/api/health/migrations`                                          | Node.js (no `runtime` segment export) | Migration-head check for the release job                                    |
| missionary | `/api/invitations/accept`                                         | Node.js (no `runtime` segment export) | Caller-token pre-membership invitation accept                               |
| missionary | `/api/media/[assetId]`                                            | Node.js (no `runtime` segment export) | Signed-in staff bounded media variant delivery                              |
| missionary | `/api/missionary/portal`                                          | Node.js (no `runtime` segment export) | Missionary workspace BFF, admin client                                      |
| missionary | `/api/missionary/check-in`                                        | Node.js (no `runtime` segment export) | The caller's own private check-in, caller session (`withOperation`)         |
| missionary | `/api/missionary/check-in/entry`                                  | Node.js (no `runtime` segment export) | Whether check-ins are offered; reads no check-in (`withOperation`)          |
| missionary | `/api/missionary/resources`                                       | Node.js (no `runtime` segment export) | Resources offered to missionaries, caller session (`withOperation`)         |
| missionary | `/api/missionary/resources/[resourceId]`                          | Node.js (no `runtime` segment export) | One offered resource, caller session (`withOperation`)                      |
| missionary | `/api/missionary/resources/entry`                                 | Node.js (no `runtime` segment export) | Whether any resource is offered (`withOperation`)                           |
| missionary | `/api/missionary/starting-guide`                                  | Node.js (no `runtime` segment export) | Offered starting guide, caller session (`withOperation`)                    |
| missionary | `/api/missionary/starting-guide/entry`                            | Node.js (no `runtime` segment export) | Whether a guide is offered, and its title (`withOperation`)                 |
| missionary | `/api/missionary/starting-guide/invitation`                       | Node.js (no `runtime` segment export) | The caller's own choice to hide the guide on Home (`withOperation`)         |
| missionary | `/api/missionary/support`                                         | Node.js (no `runtime` segment export) | A missionary's own support accounts, caller session (`withOperation`)       |
| missionary | `/api/missionary/tasks`                                           | Node.js (no `runtime` segment export) | Missionary task CRUD, admin client                                          |
| missionary | `/api/missionary/tasks/[taskId]`                                  | Node.js (no `runtime` segment export) | Missionary-owned task mutation                                              |
| missionary | `/api/missionary/tasks/counts`                                    | Node.js (no `runtime` segment export) | Missionary's own task totals, caller token                                  |
| missionary | `/api/missionary/tasks/receipts/[key]`                            | Node.js (no `runtime` segment export) | Receipt of the person's own task change, caller token                       |
| missionary | `/api/missionary/donors`                                          | Node.js (no `runtime` segment export) | Missionary donor list, redacted, `@asym/api`                                |
| missionary | `/api/missionary/donors/[donorId]`                                | Node.js (no `runtime` segment export) | Missionary partner edit, `@asym/api`                                        |
| missionary | `/api/missionary/donors/[donorId]/activities`                     | Node.js (no `runtime` segment export) | Missionary donor activity log, `@asym/api`                                  |
| missionary | `/api/missionary/donors/[donorId]/gifts`                          | Node.js (no `runtime` segment export) | One partner's gifts to the missionary, masked, `@asym/api`                  |
| missionary | `/api/missionary/donors/[donorId]/update-access`                  | Node.js (no `runtime` segment export) | Remove a partner from partners-only updates, `@asym/api`                    |
| missionary | `/api/missionary/expenses`                                        | Node.js (no `runtime` segment export) | A missionary's own expenses, read and change (`withOperation`)              |
| missionary | `/api/missionary/recurring`                                       | Node.js (no `runtime` segment export) | Missionary monthly support, masked donors, `@asym/api`                      |
| missionary | `/api/missionaries`                                               | Node.js (no `runtime` segment export) | Admin client                                                                |
| missionary | `/api/missionaries/[id]/metrics`                                  | Node.js (no `runtime` segment export) | Admin client                                                                |
| missionary | `/api/monitoring`                                                 | Node.js (no `runtime` segment export) | Error tunnel to the one configured Sentry project, at most 2 MiB            |
| missionary | `/api/posts`                                                      | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| missionary | `/api/posts/[postId]`                                             | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| missionary | `/api/posts/[postId]/comments`                                    | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| missionary | `/api/posts/[postId]/like`                                        | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| missionary | `/api/posts/[postId]/prayer`                                      | Node.js (no `runtime` segment export) | `next/headers` cookies(), server client                                     |
| missionary | `/api/posts/[postId]/withdraw`                                    | Node.js (no `runtime` segment export) | Request-scoped own-ministry withdrawal                                      |
| missionary | `/api/profile`                                                    | Node.js (no `runtime` segment export) | Service role; selected-assignment missionary RPCs                           |
| missionary | `/api/profile/withdraw`                                           | Node.js (no `runtime` segment export) | Request-scoped own-ministry profile revision withdrawal                     |
| missionary | `/api/updates/media/start`                                        | Node.js (no `runtime` segment export) | Start an own-ministry image upload                                          |
| missionary | `/api/updates/media/finalize`                                     | Node.js (no `runtime` segment export) | Finalize an own-ministry image upload                                       |

AL-2681 retired admin `/api/donate/outbox` (part C-2a) and `/api/webhooks/stripe` on all three
apps (part C-2b); donor `/api/donations` answers `GET` only.

Contribution operation routes added after the main table to avoid reflowing the
full inventory around long dynamic path names.

| App   | Route family                                                 | Runtime policy                        | Reason                                                                                            |
| ----- | ------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| admin | `/api/admin/contribution-operations/[contributionId]`        | Node.js (no `runtime` segment export) | Caller-session gift detail (`withOperation`)                                                      |
| admin | `/api/admin/contribution-operations/actions`                 | Node.js (no `runtime` segment export) | Staff approve, relink and queue single receipt resends on their own session using `withOperation` |
| admin | `/api/admin/contribution-operations/parked`                  | Node.js (no `runtime` segment export) | Read and resolve parked provider payments                                                         |
| admin | `/api/admin/contribution-operations/policy`                  | Node.js (no `runtime` segment export) | Read and set the approval policy                                                                  |
| admin | `/api/admin/contribution-operations/posted-changes`          | Node.js (no `runtime` segment export) | Read, request or decide posted changes                                                            |
| admin | `/api/admin/contribution-operations/posted-changes/preview`  | Node.js (no `runtime` segment export) | Preview how an amount is shared over the gift lines, or what the donor will see                   |
| admin | `/api/admin/contributions/[contributionId]/deductibility`    | Node.js (no `runtime` segment export) | Caller-token read of what the donor received, by gift line                                        |
| admin | `/api/admin/contributions/[contributionId]/receipt-file`     | Node.js (no `runtime` segment export) | Staff receipt file state                                                                          |
| admin | `/api/admin/contributions/[contributionId]/receipt-file/pdf` | Node.js (no `runtime` segment export) | Staff receipt file PDF download                                                                   |

## Phase 22 D17 public-subject runtime split

The CRM operational layer owns Ministry Project identity/lifecycle; Phase 13
owns Giving Campaign and Designation sources; Phase 22 owns the exact typed Page
Subject Binding; Payload owns authored presentation; and Phase 5 serves only the
current release-pinned Phase-10-safe subject snapshot. The current public CMS
Project Page route and `fundId` serializer are migration evidence, not this
contract. No anonymous route may query raw source or binding tables, and D7
remains the independent CTA/Giving authority even when the same Designation is
also the Page subject.

## Phase 22 D19 Missionary subject and support-access split

The CRM operational layer owns Ministry Assignment identity and effective-dated
Party memberships; Phase 22 owns the Missionary Page Subject Binding plus
separate display/contributor facts; Phase 21 owns any finance-authorized
Ministry-Assignment-to-Support-Assignment binding; and Phase 12 is the sole
server-side policy decision point for each person's exact Support Workspace
projection. The public runtime consumes only the release-pinned Phase-10-safe
Missionary subject snapshot. Authenticated support reads use coarse Tenant RLS
as defense in depth and then re-prove current purpose, target, module, field,
currency, history floor, and authorization epoch server-side. Raw financial
tables and Realtime payloads are never browser authorities, and a page,
membership, marriage, team relationship, Designation, notification preference,
or Support Binding grants no financial access.

## Phase 22 D20-D21 Public Ministry catalog and reader transition

The current generic Payload blocks, published-only public
handlers, duplicated serializers, and donor fetch caches are prototype and
migration seams. D20 requires one immutable family-qualified semantic catalog
generation for each Page family and an exact-generation-pinned D2 release; D21
then adopts the smallest complete Site/verified-host/locale dependency closure
through private, non-authoritative preparation and one CAS-guarded reader-
generation transition. The final transaction compares precomputed immutable
digests and owner epochs, appends its receipt, and emits a D18 cause; it does not
rescan the cohort or lock Payload, Vercel, crawlers, or social providers.

After that transition, the Phase 5/D18 gateway is the only public reader. Old
deployments and cache namespaces must honor the current cohort head or fail
closed; runtime rollback, provider status, or cache purge cannot restore the
pre-Phase-22 reader. A frozen compatible-legacy renderer may serve only an
immutable D2 release normalized into the current gateway and may never perform
request-time raw legacy reads or accept later legacy edits.

## Phase 22 D22 Public Page operations projection split

Current Payload collection lists and `_status`, the public directory, and the
generic Mission Control `/api/admin/mission-control/needs-attention` and task
surfaces are migration or UI evidence only; D22 is not implemented by them.
D22 privately derives permission-filtered source causes and Page impacts into
exactly three stable views: **To review**, **Needs attention**, and **All
pages**. It creates no Page health or resolution state. Its actions route to the
applicable current source-owner command boundary, and an optional same-scope
shared task may coordinate follow-up only. Task completion, dismissal, or
deletion closes no source cause or Page impact.

## Phase 22 D23 Public Page setup/settings projection split

The current mutable `org-settings` JSON, Payload preferences and collection
defaults, tenant-only pickers, and browser settings forms are not D23 authority.
D23 privately composes exact source-owned profile versions and capability facts
for one complete authorized scope. One literal Change action re-proves current
owner truth and invokes only that owner's typed immutable-successor command.
The projection stores no setting, public-serving state, readiness, activation,
operations resolution, AI credential, or per-Page choice. Missing or unavailable
owner truth fails honestly without changing the public runtime.

## Phase 22 D24 staff-revision command split

The browser and Web Studio editor remain thin. Payload may prepare one private,
structurally inert content version under the authenticated actor with
`overrideAccess: false` and `overrideLock: false`; its roles, locks, autosaves,
status, restore, and native publish controls are not authority. One Phase 22
server command re-proves the exact Phase 12 staff edit capability and D3/D20
allowlist, records actor/predecessor/content-source provenance, and idempotently
CAS-advances the D1 working head. Ambiguous outcomes use authoritative readback
and inspect-before-retry; abandoned prepares use orphan reconciliation. D4/D5
and D2 remain the only review and release lane.

## Phase 22 D25 derived-action and recovery split

The browser receives only a permission-filtered, disposable Editorial
Actionability Evaluation; it never decides whether stored work is actionable.
The Phase 22 server resolver reads current D1-D24 owner heads, and the selected
owner command repeats its exact proof at commit. Operational Postgres receives
no D25 status, queue, recovery body, per-autosave event, expiry scan, or
materialized projection.

Payload may store one private mutable recovery buffer for the exact Page and
locale beneath the expected coherent working head and editor lease. Only an
immutable sealed semantic version and digest may enter a D1 revision or D4/D5
candidate reference. D24's reference-safe reconciler owns scratch and inert-
prepare cleanup; ambiguity preserves the item. Review or reuse routes back
through one newly attributed, same-scope D1 successor and never restores,
merges, submits, publishes, or creates a second head.

## Phase 22 D26 candidate-attestation split

Current browser copy, upload completion, Payload roles, terms, `_status`, and
native publish create no D26 evidence. The Phase 22 server's existing final
submit/publish command alone re-proves the actual actor and exact scope, then
atomically records the immutable candidate and constant-size Public Content
Sharing Attestation. D2 or D11 references it at release; the public runtime
performs no attestation lookup. There is no new table, checkbox, mutable Page
flag, inherited evidence, or provider bypass.
