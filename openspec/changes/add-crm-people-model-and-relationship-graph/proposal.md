# Proposal: CRM People Model And Relationship Graph

Tracking issue: [AL-605](https://github.com/Asymmetric-al/core/issues/605) (Phase 9 docs foundation; parent epic [#604](https://github.com/Asymmetric-al/core/issues/604)).

## Why

Asym Postgres owns all CRM truth ([ADR-0001](../../../docs/adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md)), and `public.parties` with `donors.party_id` and `public.account_links` now exist on `develop`. Today, `parties` still lacks `party_kind` (including "not known"), households, organizations, stored and derived relationships, kind-scoped staff lists, and a side-by-side duplicate review queue. Locking the party topology, unknown-kind rules, relationship graph, and staff list/duplicate contracts now — before tenant party data accumulates — prevents costly post-launch re-platforming and gives Phase 9 work a single durable contract.

This is a dedicated change rather than an addition to `sitestacker-parity` (program governance umbrella) or `build-crm-cms-database-foundation` (which explicitly stops at thin `parties` and `account_links` in its decision 7).

## What Changes

- **Party spine for people, households, and organizations (`crm-core`):**
  - A person is a row of `public.parties` directly; there is no `persons` table and no `person_id` column ([ADR-0213](../../../docs/adr/0213-profile-claim-anchor-and-reserved-person-foundation.md), amended 2026-11-17). Sign-in accounts connect through `public.account_links`.
  - `parties.party_kind` (planned) is `TEXT` + named `CHECK` admitting `'person'`, `'household'`, and `'org'` (`'group'` reserved and not built), and may be `NULL` ("not known" per the owner's ruling of 28 December 2026). Only a documented fact fills `party_kind`, never a guess from a default; once set, it never changes; an existing record never becomes a household; an unclassified party (`party_kind IS NULL`) can be neither merged nor redirected.
  - Shared-PK subtype tables for households (`households`) and organizations (org subtype, where a church is `party_kind = 'org'` with `org_type = 'church'`) share the `id` of their `public.parties` row, with a kind-matched composite foreign key.
  - Every donor has exactly one party (`donors.party_id`, no second donor key on gifts); a household is never the legal donor and never a ministry worker's party.
  - `merged` is read from the tombstone pointer to the surviving record (`merged_into_party_id IS NOT NULL`), never stored as a `lifecycle_status`.
- **Single-edge stored relationships and read-only derived views (`crm-core`):**
  - `crm_relationships` (planned) stores one canonical, time-bound row per edge (never mirrored pairs; ended via `ended_at`, never hard-deleted), typed by a seeded `crm_relationship_types` catalog that structurally blocks derived kinds (`CHECK` + API + test).
  - Derived edges (supports under `supports_policy_v1`, open household memberships from `household_members`, open organization contacts from `org_contacts`) come from checked read-only functions (ADR-0247); derived display roles (`(party_id, role_key, since, until, provenance)`) are read-only views. They never grant or widen access; authorization keeps its existing sources. Giving-derived edges inherit FINANCE visibility and respect donor anonymity. `household_members` is grandfathered for households only; future group kinds wait for Phase 37.
- **Duplicate visibility without merging (`crm-core`, `platform-surfaces`):**
  - `public.donor_merge_candidates` is the sole store for possible duplicates (`crm_merge_candidates` is not extended and was dropped on `develop`).
  - Staff open candidate pairs from `/crm/duplicates` in the one comparison that the Phase 4 merge workbench uses ([#514](https://github.com/Asymmetric-al/core/issues/514)), without executing a merge, undo, or purge. A pair is visible only when it is open, the caller can read both original and both surviving donors, none of them is protected, and the survivors are distinct; every other pair looks like one that does not exist.
- **System boundaries (`platform-boundaries`):**
  - Record that, within the operational layer, Asym Postgres owns the party record, relationship graph, party-keyed notes/activity, and CRM audit, while this model links to gift, receipt, statement, CMS, and communication records and never becomes their write authority. The accepted split between operational and public truth stays in force.
  - Store a staff-facing change, its audit row, and the activity row it requires in one transaction (PRD A17).
  - Enforce tenant isolation via composite keys, `ENABLE` and `FORCE` RLS, and guarded commands (`docs/security/tenant-guard.md`; `withTenant` takes no new callers), alongside Member Care exclusion and the A11 payment-data guardrail.
- **Staff CRM lists and route family (`platform-surfaces`):**
  - Define the `/crm` route family per Phase 9 PRD A13: `/crm`, `/crm/people`, `/crm/households`, `/crm/organizations`, `/crm/churches` (pinning `org_type = 'church'`), `/crm/relationships`, `/crm/duplicates`, `/crm/tasks`, and one canonical detail route per kind with an intercepting `@drawer`. `/crm` lists every party the caller can read, with a filter for records whose kind is not known.
  - Specify search, filters, URL-as-state, and keyset pagination (including `, % ( )` round-tripping) on `/crm/people`, `/crm/households`, `/crm/organizations`, and `/crm/churches`, and side-by-side duplicate review on `/crm/duplicates`.
  - Specify one CRM record search over party names and donor email and phone in the existing Cmd-K palette, grouped by kind with the caller's recent records first, that never matches a field the caller cannot read.
  - Exclude `/crm/activity` for Phase 9, defer `/crm/files` (Phase 29) and `/crm/settings` (Phase 11/12), and keep no redirects or aliases for URL shapes from before Phase 9, such as `?donor=`.
- **Decision record and glossary:** [ADR-0247](../../../docs/adr/0247-party-model-topology-for-crm-depth.md) locks the five topology rulings and candidate dispositions; `CONTEXT.md` and `docs/prds/sitestacker-parity/parity-matrix.md` are synchronized.

## Capabilities

### New Capabilities

None. All requirements extend existing platform and CRM capabilities.

### Modified Capabilities

- `crm-core`: Add requirements for the party spine (people, households, organizations, churches, donor binding, lifecycle/tombstone), unknown `party_kind` (`NULL`) discipline, single-edge stored relationships, read-only derived-edge functions and derived-role views, and side-by-side duplicate review over `donor_merge_candidates`.
- `platform-boundaries`: Add the requirement that Asym Postgres owns CRM party, graph, note, activity, and audit truth while linking to (never owning) money, receipt, statement, CMS, and communication truth, with guarded commands and strict authorization/Member Care/payment boundaries.
- `platform-surfaces`: Add the requirement for Mission Control's `/crm` route family, kind-scoped staff lists (`/crm/people`, `/crm/households`, `/crm/organizations`, `/crm/churches`) with search and filters, side-by-side duplicate review (`/crm/duplicates`), and explicit route exclusions/deferrals. Add the requirements for one canonical page per record without aliases for old URL shapes, and for one global CRM search.

## Non-Goals

Nothing in this proposal marks planned work as built. This change does not cover:

- Executing merges, undoing merges, or purging merged shells (governed by [ADR-0216](../../../docs/adr/0216-non-destructive-source-governed-replayable-donor-merge.md), tracked separately).
- Account claiming and legacy invitations (governed by ADR-0213 and ADR-0215).
- Multi-participant Ministry Assignments (governed by ADR-0136 and ADR-0237).
- Dropping legacy `donors` columns (`type`, `organization`, `spouse`, `notes`, `missionary_id`) or `donor_activities`.
- Future group kinds (`team`, `region`, `committee`, `circle`) and shared `groups` / `group_memberships` tables (Phase 37).
- Tag taxonomy and custom fields (Phase 11), staff relationship-type catalog UI (Phase 11/12), and cultivation stages (Phase 27).

## Impact

- **Documentation (this foundation slice):** `docs/adr/0247-party-model-topology-for-crm-depth.md`, `docs/adr/registry.md`, `CONTEXT.md`, `docs/prds/sitestacker-parity/parity-matrix.md`, and this OpenSpec change.
- **Future implementation slices (unbuilt):** `supabase/migrations/` (additive migrations and rollbacks for `parties` extensions, `households`, `household_members`, org subtype, `org_contacts`, `crm_relationship_types`, `crm_relationships`, derived-edge functions, derived-role views, guarded commands), `packages/api/src/` (party, relationship, search, duplicate-review, and list services), `apps/admin/app/(app)/crm/` (kind-scoped list routes and duplicate review surface), and real-database + negative security tests.
- **Authority conflicts surfaced:** Older Phase 9 PRD references to a `persons` table are overtaken by ADR-0213 (amended 2026-11-17); older references to `withTenant` are overtaken by ADR-0224 and `docs/security/tenant-guard.md`; `public.crm_merge_candidates` is already dropped on `develop` (`20261121030001_drop_crm_merge_candidates.sql`).

## Rollback

This foundation slice contains documentation and OpenSpec planning files only. Reverting its commits restores the prior documentation with no database or runtime impact. Each future implementation slice carries its own additive migration, rollback script, and expand-contract plan.
