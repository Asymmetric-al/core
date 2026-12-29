# Tasks: CRM People Model And Relationship Graph

Nothing below marks planned implementation work as built. Tasks in sections 2–7
remain unchecked until each slice merges with its tests and migration proof.

## 1. Documentation Foundation (#605)

- [x] 1.1 Author and register [ADR-0247](../../../docs/adr/0247-party-model-topology-for-crm-depth.md) in `docs/adr/registry.md`; verify all five topology rulings, the 28 December 2026 unknown-kind ruling, standing invariants, and launch candidate dispositions are recorded without duplicating earlier ADRs.
- [x] 1.2 Author `proposal.md`, `design.md`, `tasks.md`, and `specs/{crm-core,platform-boundaries,platform-surfaces}/spec.md` in this change; verify with `bun run openspec:validate` and `bun run verify:openspec-deltas`.
- [x] 1.3 Correct stale party wording in `CONTEXT.md`, add missing glossary terms (`Kind not known`, `Household member`, `Organization contact`, `Surviving record`), and add the four launch-term mappings without duplicating entries.
- [x] 1.4 Repair `docs/prds/sitestacker-parity/parity-matrix.md` Area 2 to planned-not-built with the build-time flip discipline, and verify `phase-map.md`, Phase 7/4/8 congruence items, and `docs/guides/features/twenty-crm-integration/**` retirement banners are intact.

## 2. Party Spine Extensions, Subtypes, And Unknown-Kind Rules (Planned)

- [x] 2.1 (#570) Extend `public.parties` with nullable `party_kind` (`CHECK` over `'person'`, `'household'`, `'org'`; `'group'` rejected; immutable once set; never `'household'` on an existing row; never `'org'` for a ministry worker's record, also before its kind has been filled) and `party_kind_source`. Fill the kind only from the documented facts that ADR-0247 lists. Record ministry and qualifying donor facts in the writing transaction. Fill existing records in small batches, including those with person creation receipts, and skip untouched reversible imports. Verify with forward -> rollback -> forward replay and two-tenant real-database tests. See `supabase/migrations/*_al570_*.sql` and `tests/unit/acceptance/issue-570/`.
- [x] 2.2 (#570) Add `households`, `household_members` (time-bound, no overlapping intervals for a person, no DELETE for application roles), `org_profiles` (carrying `org_type` with `'church'`, EIN, `legal_name`, `is_matching_gift_company`), and `org_contacts` (time-bound, inert, no DELETE for application roles). Only `households` and `org_profiles` share the ID of their party; each `household_members` and `org_contacts` row has an ID of its own and composite same-tenant foreign keys to its household or organization subtype and its person, with the person kind checked in the key. Add ENABLE and FORCE RLS, `tenant_guard_isolation` policies, explicit REVOKE/GRANT, field-policy rows, and grant fragments; verify with two-tenant real-database tests, including that a household is refused as the party of a donor and of a ministry worker, on insert and on update, and that one person can have two memberships one after the other. See `supabase/migrations/*_al570_households_and_organizations.sql` and `tests/unit/acceptance/issue-570/`.
- [x] 2.3 (#570) Add nine guarded SQL commands in `tenant_guard` to classify unknown parties from documented facts and manage households, members, organizations and contacts. They add no `withTenant` callers. TypeScript callers come with the first screens. See `supabase/migrations/*_al570_*_commands.sql` and the two-tenant, concurrent session and rollback tests in `tests/unit/acceptance/issue-570/`.
- [x] 2.4 (#2278) Extend `public.parties` with `lifecycle_status` (`active`, `inactive`, `archived`, `deceased`; `'merged'` and cultivation stages rejected), flat `tags`, and `merged_into_party_id`. Enforce the same-tenant, same-kind foreign key and `CHECK (merged_into_party_id IS NULL OR party_kind IS NOT NULL)`, and reject self-pointers. Apply the same rule to `donor_merge_redirects` through each donor's party, for direct writes and for guarded commands, both when a redirect is written and when a donor at either end is moved to another party. Verify with replay and two-tenant real-database tests of direct writes with an unknown source, an unknown target, and different kinds; the test of the unknown source must fail when the CHECK is removed. See `supabase/migrations/*_al2278_*.sql` and `tests/unit/acceptance/issue-2278/`.
- [x] 2.5a (#2279) Move the missionary's partners, "Add partner", and the imports from the legacy `donors` columns to the party spine, showing "not known" where no fact exists and never falling back to a person. Verified by the two-tenant partner and import tests in `issue-2279`.
- [ ] 2.5b (#2279) Move the office's record, list, search, and relationships page from the legacy `donors` columns to the party spine, showing "not known" where no fact exists and never falling back to a person.
- [ ] 2.6 (#620, #617) Store every staff-facing CRM change in one guarded transaction with its `crm_audit_events` row and the `crm_activity_events` row it requires; verify against the database that a failing audit write and a failing activity write each leave none of the three behind.

## 3. Relationship Graph, Catalog, And Derived Views (Planned)

- [x] 3.1 (#607) Add `crm_relationship_types` (seeded catalog with DB `CHECK` blocking derived kinds) and `crm_relationships` (single canonical time-bound row per edge, ended via `ended_at`, never mirrored or deleted, partial unique active indexes including Phase 27 D30 staff-assignment role identity) plus guarded SQL cores for later staff commands and a rollback. Two-tenant tests in `issue-607/` show both the CHECK and the add core refuse derived kinds. Replay restores the catalog.
- [x] 3.2 (#608) Add checked read-only relationship functions (`public.crm_relationship_list`, ADR-0247) uniting stored edges, supports (`supports_policy_v1`), open `household_members`, and open `org_contacts` with provenance and keyset pagination. Two-tenant real-database tests in `tests/unit/acceptance/issue-608/` verify FINANCE visibility, donor anonymity, protected merges, pagination, and Member Care exclusion.
- [x] 3.3 (#609) Add the checked read-only display-roles function `public.crm_derived_roles` (ADR-0247) returning the six frozen columns `(tenant_id, party_id, role_key, since, until, provenance)`. Tests in `tests/unit/acceptance/issue-609/`, `tests/unit/packages/api/crm-party-roles.test.ts`, `tests/unit/config/crm-role-imports.test.ts`, and `tests/unit/scripts/migration-file-rules.test.ts` lock those columns, verify authorization code and SQL policies never depend on derived reads, and block new inline contact columns on party tables.

## 4. Kind-Scoped Staff Lists, Filters, And Search (Planned)

- [x] 4.1 (#611) Build parameterized keyset queries, filters and saved views in `packages/api`. One checked, inlinable function reads the lists for `/crm` (every readable party, with a "Kind not known" filter), `/crm/people`, `/crm/households`, `/crm/organizations` and `/crm/churches`. Unknown records never count as people. Unit, two-tenant and live route tests cover nested filters, `, % ( )` round trips and Member Care exclusion.
- [x] 4.2 Build the Mission Control list routes `/crm`, `/crm/people`, `/crm/households`, `/crm/organizations`, `/crm/churches`, and the thin `/crm/tasks` work queue (`My tasks` / `All tasks` over projected attention items with hidden/empty party column before #618) using shared `@asym/ui` `base-maia` / `DataGridPanel` primitives, URL-as-state, and Next.js App Router layout + Suspense. Signed-in Playwright journeys cover all six routes, private views, personal and organization defaults, accessibility and organization changes. The person page address remains with #613, and party-linked tasks and mutations stay with #618.
- [x] 4.3 (#619) Extend the existing Mission Control Cmd-K palette with one CRM record search over party names and donor email and phone, grouped by kind, and keep its navigation and fund search. Put the caller's recent records first and check at read time that each is still readable. Leave Member Care and giving-derived facts out of index, matching, ranking, and snippets, and let a field outside the caller's record projection produce no match; verify with two-tenant, Member Care, hidden-field, and `, % ( )` round-trip tests, and with two callers whose recent records differ, one of them no longer readable.
- [x] 4.4 (#570) Let staff say what a record is in All records with the “Kind not known” filter. The staff route calls `set_crm_party_kind` after confirmation naming the one record (or the count for more than one) and the kind. `crm-party-kind.live.test.ts` covers two tenants, concurrent choices and rollback on audit failure. `auth-crm-lists.spec.ts` checks the question and the result for each record with a signed-in browser.

## 5. Side-By-Side Duplicate Review Without Merging (Planned)

- [x] 5.0 (#513) Search one organization on request and on a schedule, and file undecided pairs for review without merging. The real-database tests in `tests/unit/acceptance/issue-513` cover isolation, eligibility, concurrent writers, import reversal and searches of 20,000 records.
- [x] 5.1a (#514) Add caller-token, capability-checked read-only duplicate readers (`public.crm_duplicate_pairs`, `public.crm_duplicate_pair`, and the `authenticated`-only `RESTRICTIVE` policy `crm_duplicate_pairs_visible_only` on `public.donor_merge_candidates`) and `GET /api/admin/crm/duplicates` plus `GET /api/admin/crm/duplicates/[pairId]` in `packages/api/src/admin/crm/duplicates/`, hiding ineligible pairs identically to unknown IDs and gating giving figures on `contributions.view_detail`. Two-tenant real-database and API tests in `tests/unit/acceptance/issue-514/` and `tests/unit/packages/api/admin/crm-duplicates.test.ts` verify visibility, ordering, pagination, giving gates, and neutral 404 responses.
- [ ] 5.1b (#514) Move the donor-detail duplicate warning query in `packages/api/src/admin/crm/detail/service.ts` onto `public.crm_duplicate_pairs` (currently guarded by `crm_duplicate_pairs_visible_only`), add `first_gift_on` to `public.crm_duplicate_pair` once an existing giving reader provides it, and add gift counts and money-at-stake ordering once Phase 13 giving facts exist.
- [x] 5.2a (#514) Build the read-only `/crm/duplicates` review list and `/crm/duplicates/[pairId]` side-by-side comparison on the reusable `DuplicatePairComparison` component (`apps/admin/app/(app)/crm/duplicates/duplicate-pair-comparison.tsx`), defaulting to differing fields, flagging unknown-kind records as not mergeable, and executing no mutation. Verified by `tests/unit/apps/admin/app/crm-duplicates.test.tsx` and `tests/e2e/auth-crm-duplicates.spec.ts`.
- [ ] 5.2b (#514) Add the interactive Phase 4 merge workbench controls (per-field selection, surviving-record preview, `previewMerge`, audited `executeMerge`, dismiss, and undo/unmerge) on top of `DuplicatePairComparison`, plus the CRM records multi-select entry point.

## 6. Record Pages, Engagement, And Remaining Routes (Planned)

- [ ] 6.1 (#613) Build the canonical detail pages `/crm/<kind>/[id]` with one record shell for every kind and for records whose kind is not known, intercepted by `@drawer` from a list and rendered as a full page on direct navigation or refresh. Add the `packages/api` callers of the household, member, organization and contact commands from task 2.3.
- [ ] 6.2 (#616, #617) Add party-keyed notes and the activity timeline composed at read, with Member Care excluded.
- [x] 6.3a (#625) Read relationships, roles and commitments at `/crm/relationships`. Signed-in journeys cover both tabs.
- [ ] 6.3b (#625) Add, change and end relationships, and show relationships on the record page.
- [x] 6.3c (#612) Build `/crm/tasks` (`My tasks` / `All tasks` over projected attention items with hidden/empty `Record` column, `GET /api/admin/crm/tasks`, `public.crm_task_rows` with bounded `summary_sort`, `tenant_guard.crm_task_assignments`, shared keyset list hook, URL-as-state, live PostgREST contract tests, and sixth-route e2e a11y coverage). Party-linked tasks and task mutations stay with #618.
- [ ] 6.4 Add governed CSV export of lists under ADR-0212.

## 7. Cross-Slice Integration And Guardrails (Planned)

- [ ] 7.1 (#622) Register permanent negative tests and CI gates covering cross-tenant isolation, unknown-kind merge/redirect refusal, authz import isolation, derived-roles schema shape, no-inline-contact-column lint, FINANCE/anonymity on giving edges, Member Care exclusion, and narrow-surface leak checks; verify all pass on CI. Permanent negative tests already built across the Phase 9 / Phase 4 slices (remaining cross-surface bundle stays with #622):
  - `tests/unit/acceptance/issue-570/isolation.realstack.acceptance.test.ts` (#570: tenant isolation, checked kinds, household refusal on donors and workers)
  - `tests/unit/acceptance/issue-570/party-spine.realstack.acceptance.test.ts` (#570: unknown-kind preservation, immutability, no household conversion)
  - `tests/unit/acceptance/issue-570/command-boundaries.realstack.acceptance.test.ts` (#570: cross-tenant and non-staff command refusals)
  - `tests/unit/acceptance/issue-2278/party-lifecycle.realstack.acceptance.test.ts` (#2278: lifecycle CHECK rejection and unknown-kind tombstone refusal)
  - `tests/unit/acceptance/issue-2278/redirects.realstack.acceptance.test.ts` (#2278: unknown-kind and cross-kind refusal on `donor_merge_redirects`)
  - `tests/unit/acceptance/issue-2279/partners.realstack.acceptance.test.ts` (#2279: missionary tenant scope, anonymous/protected partner redaction, role refusals)
  - `tests/unit/acceptance/issue-2279/readers.acceptance.test.ts` (#2279: inventory gate on remaining application readers of legacy donor columns)
  - `tests/unit/acceptance/issue-620/audit-values.realstack.acceptance.test.ts` (#620: separation and owner-only access on `private.crm_audit_values`)
  - `tests/unit/acceptance/issue-620/shared-mailbox.realstack.acceptance.test.ts` (#620: protected-worker silence and tenant boundary on shared-mailbox creation)
  - `tests/unit/acceptance/issue-607/isolation.realstack.acceptance.test.ts` (#607: cross-tenant isolation and derived-kind CHECK/command rejection)
  - `tests/unit/acceptance/issue-607/rules.realstack.acceptance.test.ts` (#607: endpoint-kind, role, self-edge, and active-uniqueness refusals)
  - `tests/unit/acceptance/issue-608/visibility.realstack.acceptance.test.ts` (#608: FINANCE visibility, donor anonymity, protected merges, Member Care exclusion)
  - `tests/unit/acceptance/issue-609/contract.realstack.acceptance.test.ts` (#609: frozen six-column role contract and SQL policy/authz exclusion)
  - `tests/unit/acceptance/issue-609/portals.realstack.acceptance.test.ts` (#609: runtime proof that display roles and edges never widen portal or staff access)
  - `tests/unit/config/crm-role-imports.test.ts` (#609: Oxlint import gate for `packages/auth`, `packages/api/src/auth`, and `packages/api/src/principal`)
  - `tests/unit/scripts/migration-file-rules.test.ts` (#609: migration lint rejecting new inline contact columns on party tables)
  - `tests/unit/acceptance/issue-611/party-rows.realstack.acceptance.test.ts` (#611: two-tenant list/facet isolation, protected masking, Member Care exclusion)
  - `tests/unit/acceptance/issue-611/party-views.realstack.acceptance.test.ts` (#611: saved-view privacy, tenant isolation, system/sharing/board refusals)
  - `tests/integration/api-contract/crm-party-lists.live.test.ts` (#611: literal `, % ( )` round-trip, keyset boundaries, cross-scope cursor refusals)
  - `tests/unit/acceptance/issue-612/tasks.realstack.acceptance.test.ts` (#612: two-tenant isolation, per-issue-type capability gates, zero broadened grants, raw-detail/synthetic/dismissed/suppressed/Member-Care exclusion, My/All scope, bounded `summary_sort`, and `, % ( )` search)
  - `tests/integration/api-contract/crm-tasks.live.test.ts` (#612: live PostgREST 5-sort bi-directional paging, NULLS LAST `dueAt` transitions, 1500-ASCII/500-Thai/400-emoji cursor bounds with tie-breaking, and outer-AND `mine` pinning)
  - `tests/unit/acceptance/issue-619/search.realstack.acceptance.test.ts` (#619: cross-tenant, protected-alias, Member Care, finance-provenance, and `, % ( )` search checks)
  - `tests/unit/acceptance/issue-619/search-plans.realstack.acceptance.test.ts` (#619: structural check limiting search to allowed relations and one `UNION ALL`)
  - `tests/unit/acceptance/issue-513/scan.realstack.acceptance.test.ts` (#513: tenant isolation and protected/merged/withdrawn exclusion in duplicate scans)
  - `tests/unit/acceptance/issue-625/commitment-names.realstack.acceptance.test.ts` (#625: `contributions.view_detail` gate and protected-giver masking on commitments)
  - `tests/unit/acceptance/issue-514/visibility.realstack.acceptance.test.ts` (#514: identical hidden/unknown pair responses across list, detail, table reads, and warnings)
- [ ] 7.2 Record build and verification evidence before flipping Area 2 in `docs/prds/sitestacker-parity/parity-matrix.md` from planned to built.

## Not covered by this change

- Merge execution, replayable undo, and completeness-gated shell purge (ADR-0216).
- Account claiming and legacy invitations (ADR-0213, ADR-0215).
- Multi-participant Ministry Assignments (ADR-0136, ADR-0237).
- Dropping legacy `donors` columns (`type`, `organization`, `spouse`, `notes`, `missionary_id`) and `donor_activities`.
- Future group kinds (`team`, `region`, `committee`, `circle`) and shared `groups` / `group_memberships` tables (Phase 37).

## Workflow follow-up

- Keep this change active until its implementation tasks and verification evidence are merged on `develop`.
- Archive only after whole-change OpenSpec Verify passes and all in-scope tasks are complete.
