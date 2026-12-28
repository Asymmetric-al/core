# Tasks: CRM People Model And Relationship Graph

Nothing below marks planned implementation work as built. Tasks in sections 2–7
remain unchecked until each slice merges with its tests and migration proof.

## 1. Documentation Foundation (#605)

- [x] 1.1 Author and register [ADR-0247](../../../docs/adr/0247-party-model-topology-for-crm-depth.md) in `docs/adr/registry.md`; verify all five topology rulings, the 28 December 2026 unknown-kind ruling, standing invariants, and launch candidate dispositions are recorded without duplicating earlier ADRs.
- [x] 1.2 Author `proposal.md`, `design.md`, `tasks.md`, and `specs/{crm-core,platform-boundaries,platform-surfaces}/spec.md` in this change; verify with `bun run openspec:validate` and `bun run verify:openspec-deltas`.
- [x] 1.3 Correct stale party wording in `CONTEXT.md`, add missing glossary terms (`Kind not known`, `Household member`, `Organization contact`, `Surviving record`), and add the four launch-term mappings without duplicating entries.
- [x] 1.4 Repair `docs/prds/sitestacker-parity/parity-matrix.md` Area 2 to planned-not-built with the build-time flip discipline, and verify `phase-map.md`, Phase 7/4/8 congruence items, and `docs/guides/features/twenty-crm-integration/**` retirement banners are intact.

## 2. Party Spine Extensions, Subtypes, And Unknown-Kind Rules (Planned)

- [ ] 2.1 (#570) Extend `public.parties` with nullable `party_kind` (`CHECK` over `'person'`, `'household'`, `'org'`; `'group'` rejected; immutable once set; never `'household'` on an existing row) and the documented fact that set it; fill it only from documented facts, for new records in the same transaction and for existing records in small batches; verify with forward -> rollback -> forward replay and two-tenant real-database tests.
- [ ] 2.2 (#570) Add `households`, `household_members` (time-bound, non-overlapping active membership, never deleted), `org_profiles` (carrying `org_type` with `'church'`, EIN, `legal_name`, `is_matching_gift_company`), and `org_contacts` (time-bound, inert, never deleted) with shared-PK kind-matched composite FKs, ENABLE and FORCE RLS, `tenant_guard_isolation` policies, explicit REVOKE/GRANT, field-policy rows, and grant fragments; verify with two-tenant real-database tests including household-as-donor refusal.
- [ ] 2.3 (#570) Add guarded SQL commands in `tenant_guard` (`docs/security/tenant-guard.md`, adding zero `withTenant` callers) and `packages/api` service callers to classify unknown-kind parties from documented facts and manage households, members, organizations, and contacts; verify with TDD unit and real-database isolation tests.
- [ ] 2.4 (#2278) Extend `public.parties` with `lifecycle_status` (`active`, `inactive`, `archived`, `deceased`; `'merged'` and cultivation stages rejected), flat `tags`, and composite same-tenant `merged_into_party_id` (refusing `party_kind IS NULL` as source or target, refusing self-pointers, and requiring matching non-null `party_kind`); verify with replay and two-tenant real-database tests.
- [ ] 2.5 (#2279) Move every reader of a record's kind, organization, and household from the legacy `donors` columns to the party spine, showing "not known" where no fact exists and never falling back to a person.

## 3. Relationship Graph, Catalog, And Derived Views (Planned)

- [ ] 3.1 (#607) Add `crm_relationship_types` (seeded catalog with DB `CHECK` blocking derived kinds) and `crm_relationships` (single canonical time-bound row per edge, ended via `ended_at`, never mirrored or deleted, partial unique active indexes including Phase 27 D30 staff-assignment role identity) plus guarded SQL commands and rollback; verify with two-tenant real-database tests proving derived kinds fail at DB and API layers.
- [ ] 3.2 (#608) Add `security_invoker = true` derived edge views (`supports_policy_v1`, `household_members`, `org_contacts`) and one `UNION ALL` provenance-labeled relationship surface with keyset pagination; verify with real-database tests for FINANCE visibility, donor anonymity, and Member Care exclusion.
- [ ] 3.3 Add the frozen derived-roles view `(party_id, role_key, since, until, provenance)`; verify with a schema-shape lock and the CI gate proving `packages/auth` never imports derived roles.

## 4. Kind-Scoped Staff Lists, Filters, And Search (Planned)

- [ ] 4.1 (#611) Build parameterized keyset list queries, saved views, and filter endpoints in `packages/api` for `/crm/people`, `/crm/households`, `/crm/organizations`, and `/crm/churches` (plus `/crm` handling `party_kind IS NULL` explicitly without misclassifying unknown rows as `'person'`); verify with unit and two-tenant real-database tests including `, % ( )` round-trip and Member Care exclusion.
- [ ] 4.2 Build the Mission Control list routes `/crm/people`, `/crm/households`, `/crm/organizations`, and `/crm/churches` using shared `@asym/ui` `base-maia` / `DataTableResponsive` primitives, URL-as-state, and Next.js App Router layout + Suspense; verify with unit tests, Playwright smoke/a11y checks, and two-tenant isolation checks.
- [ ] 4.3 (#619) Build one global CRM search over party names and donor email and phone, grouped by kind and bound to the read permissions of the record itself; verify with two-tenant, Member Care, giving-visibility, and `, % ( )` round-trip tests.

## 5. Side-By-Side Duplicate Review Without Merging (Planned)

- [ ] 5.1 Build caller-token read services in `packages/api` over `public.donor_merge_candidates` (without extending `crm_merge_candidates`) returning candidate pairs, differing fields, match signals, and unknown-kind merge-block indicators inside the caller's tenant; verify with two-tenant real-database tests.
- [ ] 5.2 Build the `/crm/duplicates` side-by-side review screen in Mission Control displaying candidate pairs and match signals with no merge, undo, or purge execution; verify with component tests and Playwright a11y/route checks.

## 6. Record Pages, Engagement, And Remaining Routes (Planned)

- [ ] 6.1 (#613) Build the per-kind detail pages with the intercepting `@drawer` route and one record shell for every kind.
- [ ] 6.2 (#616, #617) Add party-keyed notes and the activity timeline composed at read, with Member Care excluded.
- [ ] 6.3 (#618, #625) Build `/crm/tasks` and `/crm/relationships`.
- [ ] 6.4 Add governed CSV export of lists under ADR-0212.

## 7. Cross-Slice Integration And Guardrails (Planned)

- [ ] 7.1 (#622) Register permanent negative tests and CI gates covering cross-tenant isolation, unknown-kind merge/redirect refusal, authz import isolation, derived-roles schema shape, no-inline-contact-column lint, FINANCE/anonymity on giving edges, Member Care exclusion, and narrow-surface leak checks; verify all pass on CI.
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
