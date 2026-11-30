# Change: Add Organization-Level Funds

## Why

Organizations need one or more organization-level funds (such as a general fund or ministry-wide fund) so donors can deliberately support the sending organization itself and leadership and staff can inspect those funds quickly in Mission Control. Today `public.funds` has no explicit marker for organization-level funds, `deriveFundType` guesses from columns, `checkout_giving_config` omits the fund name when `missionary_id` is null, public giving routes list no organization funds, and no governed command or Mission Control screen creates or manages them.

On 30 November 2026 the owner decided that every organization has one or more organization-level funds structured as ordinary funds with their own Fund IDs, with fast staff shortcuts in Mission Control, and accepted all five recommended decisions of the organization-level funds proposal. This change records that durable product intent before any code or migration is built.

## What Changes

- **Ordinary fund model with explicit attributes:** Every organization-level fund is an ordinary `public.funds` row with its own Fund ID, explicit organization-level kind (distinct from missionary funds and reserved system funds such as `fee_cover`), three-state public visibility (`listed`, `direct_link_only`, `hidden`) independent of active/closed status, one exact `legal_entity_id` frozen once any money record names the fund (`giving_target_entity_locks`), and a restriction class (`unrestricted` by default, or `purpose_restricted`).
- **Binding owner decisions (30 November 2026):**
  1. **Provisioning and backfill:** Create one starter organization-level fund in the same transaction whenever a Legal Entity is created (through the single Legal Entity creation path, today `platform.provision_tenant`), and idempotently backfill every existing Legal Entity (including seeded ones) the same way, **hidden** until staff name and list it.
  2. **Management authority:** Managed by **organization administrators only** via the existing `contributions.manage_settings` capability (`tenant_admin` through `contribution_admin`); no new role and no wider capability bundle.
  3. **Restriction class recorded now:** Record `unrestricted` (default) or `purpose_restricted` on every organization-level fund now.
  4. **Staff shortcuts:** One organization-curated shortcut set (at most six active funds; designed for 4 to 6, with no enforced minimum) surfaced on `/reports`, on Home, and in `Mod+K` search; never individual funds in the global left sidebar.
  5. **Public template buttons and Web Studio bindings:** Template giving buttons lead to the public choice list where listed organization funds appear prominently; Web Studio binds a single-fund button or page by the fund's own Fund ID under ADR-0124 and ADR-0237.
- **No silent fallback, governed writes, honest figures:** Donors always choose an organization-level fund explicitly (ADR-0124 and ADR-0134 stand). Hidden, closed, and reserved `fee_cover` funds fail closed. Every write runs through a `tenant_guard` SQL command checking `contributions.manage_settings` and logging to `public.audit_logs`, with a mandatory reason when hiding a listed fund or closing a fund; closing a pinned fund removes its pin in the same governed command and audit row. The donation-lifecycle Closed Fund Rule governs closure, gifts in flight, renewals, and corrections. Every staff figure and Contribution Hub fund filter reads effective allocations and period net giving from the one WP8b SQL effective-amount view (excluding `fee_cover`, keeping currencies separate, keeping awaiting-review staged totals separate, never showing an available balance or `funds.current_amount`).
- **Implementation delivery (`WP8d`):** Cut into two pull requests in `tasks.md` after Release 9 and WP8b's effective-amount view, including `docs/security/field-policies/manifest.json` rows and notes on ADR-0124 and ADR-0237.

## Authority And Its Limits

- The owner's 30 November 2026 decision and five accepted answers govern this change.
- This change is **documents only** and records intended behavior. It does not prove any code, schema, manifest row, ADR note, or UI has shipped; implementation state lives only in `docs/audits/core-crm-cms-database-implementation-record.md`.
- **Reconciled conflicts with accepted specs and ADRs:**
  - _Legal Entity cross-entity checkout (`donation-lifecycle` vs ADR-0237):_ Durable `donation-lifecycle` specifies separate payment groups when a cart crosses Legal Entities, while accepted ADR-0237 (and active change `build-crm-cms-database-foundation`) records the first-release narrowing that refuses cross-entity lines before provider creation until payment groups exist. The foundation change owns that checkout amendment and the missing-binding refusal. WP8d adds only the organization-level fund lock and tests its checkout targets against the foundation rules.
  - _Capability-driven Contribution Hub access (`identity-and-access` / ADR-0210 vs proposal shorthand):_ The proposal cited `admin.gifts.manage` + `contributions.view_detail` + `staff:finance` together; under accepted `identity-and-access` and ADR-0210, server authorization checks capabilities rather than raw sub-role strings (`admin.gifts.manage` and `contributions.view_detail` admit drill-down, `contributions.apply_corrections` / `contributions.manage_receipts` gate finance actions, and `contributions.manage_settings` gates fund lifecycle writes).
  - _Field-policy protection of `public.funds` (`identity-and-access` Phase 3 sensitive-fields contract vs public display):_ `public.funds.description` is currently classified `care` and every `funds` column is Mission Control only in `docs/security/field-policies/manifest.json`. Public and donor views MUST expose only explicitly public-classified safe display fields (fund name and a dedicated optional public note, never an internal/care description) through host-resolved projections, never raw table access.
  - _Public giving choice routes (`WP7` route retirement vs proposal route names):_ `build-crm-cms-database-foundation` WP7 retires sample-data public routes (`/workers`, `/ways-to-give`) into starter layouts and release-backed pages; this change states durable behavior for the public giving choice surface and starter templates regardless of whether sample routes or WP7 release-backed pages are live.

## Non-Goals

- **No fund balance or accounting:** True fund balances (inflows minus outflows), expense tracking, and ledger exports remain in Phase 20 and Phase 21.
- **No new role or widened capability bundle:** Existing roles, sub-roles, and capability bundles stay unchanged; configurable grants wait for Phase 12.
- **No individual funds in the global sidebar:** `packages/config/navigation.ts` does not list individual funds.
- **No silent fallback or redirect:** Missing, broken, hidden, closed, or cross-entity links never fall back to an organization fund or redirect to another fund.
- **No recurring-giving engine changes:** WP12 reuses the `public.funds` eligibility and closing rules without new recurring machinery here.
- **No code, migration, manifest row, or ADR file edit in this change:** Those ship in `WP8d` PR 1 and PR 2.

## Capabilities

### New Capabilities

None. Organization-level funds extend existing durable giving, contribution-operations, surface, and access contracts rather than introducing a parallel subsystem.

### Modified Capabilities

- `donation-lifecycle`: Extend allocation-line eligibility and add the organization-level fund Legal Entity lock, and add the organization-level fund lifecycle, visibility, restriction-class, provisioning, and closing rules.
- `contribution-operations`: Extend Mission Control gift-first entry points and Contribution Hub search/filtering for organization-level fund shortcuts, effective-allocation filtering, and single-source effective-amount totals, and add governed audited fund lifecycle command rules.
- `platform-surfaces`: Extend Mission Control (curated shortcuts on Reports, Home, and `Mod+K`, `/settings/funds`, accessible period-net-giving cards, no sidebar fund entries, missionary exclusion) and the Public Tenant Website (listed organization-fund section on the public choice surface, template button destination, Web Studio UUID binding and fail-closed Give hiding).
- `identity-and-access`: Extend server-side capability enforcement for organization-level fund management (`contributions.manage_settings`, held today only by `tenant_admin`), caller-token aggregate reads (`admin.reports.view`), read-only WP10 operator support grants, missionary exclusion, and cross-tenant denial.

## Impact

- **Apps:** `apps/admin` (`/settings/funds`, `/reports`, Home, `Mod+K` search, `/contributions`), `apps/donor` (public giving choice surface, template giving buttons, `/checkout`, donor portal history/receipts), `apps/missionary` (explicitly unchanged and excluded).
- **Packages:** `packages/api` (fund management commands/handlers, caller-token report/Home/search readers, effective-allocation contribution filters, public giving config and choice-list projections), `packages/auth` (reuses existing capabilities without bundle changes), `packages/config/navigation.ts` (adds `/settings/funds` administration destination only; never individual funds).
- **Database and security metadata:** `public.funds` columns/constraints, `tenant_guard` fund commands, single Legal Entity creation path (today `platform.provision_tenant`) starter fund creation and idempotent backfill migration, `checkout_giving_config` name resolution, WP8b effective-amount readers, `docs/security/field-policies/manifest.json` rows, and notes on ADR-0124 and ADR-0237.
- **Active-change coordination:** Coordinates with `build-crm-cms-database-foundation` (WP8a/WP8b/WP8c, WP4b caller-token rules, WP7 public route lifecycle, WP10 support grants, WP12 recurring reuse) and `adopt-tenant-owned-domains` (tenant-owned home domain and Site attribution).

## Rollback

This change contains the planning documents under `openspec/changes/add-organization-level-funds/` and their binding sections under `openspec/contracts/`. Reverting its commit restores the prior documentation state with no schema, data, or runtime effect. Implementation PRs (`WP8d` PR 1 and PR 2) define their own schema and application rollback steps before real money records depend on them.
