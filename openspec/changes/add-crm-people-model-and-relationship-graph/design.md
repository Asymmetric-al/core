# Design: CRM People Model And Relationship Graph

## Context

See `proposal.md` for motivation and scope. On `develop`, `public.parties`
exists with `display_name`, Phase 10 safety columns, `import_batch_id`, and
`import_archived_at`; `public.account_links`, `donors.party_id NOT NULL`,
`missionaries.party_id`, `public.donor_merge_candidates`, and
`public.crm_audit_events` exist; `public.persons`, `person_id`, and
`public.crm_merge_candidates` have been dropped.

[ADR-0247](../../../docs/adr/0247-party-model-topology-for-crm-depth.md) locks
the five topology rulings, best-practice grounding, rejected alternatives, and
launch ADR candidate dispositions. This design maps those rulings onto the
repository's apps, packages, database objects, and security boundaries.

## Goals / Non-Goals

**Goals:**

- Extend the live `public.parties` table with `party_kind` (nullable for "not
  known", immutable once set), `lifecycle_status`, `tags`, and
  `merged_into_party_id`.
- Add the shared-PK subtypes `households` and `org_profiles`, and the
  associations `household_members` and `org_contacts` with IDs of their own, under
  composite tenant keys, FORCE RLS, and guarded commands.
- Add `crm_relationship_types` (seeded catalog rejecting derived kinds) and
  `crm_relationships` (single time-bound edge), plus checked read-only functions
  (ADR-0247) that combine stored edges with supports, open household
  memberships, and open organization contacts in one `UNION ALL` surface with
  provenance, and the frozen derived-roles function (ADR-0247).
- Deliver Mission Control staff lists (`/crm` for every record, and
  `/crm/people`, `/crm/households`, `/crm/organizations`, `/crm/churches`) with
  search, filters, URL state, and parameterized keyset pagination, one CRM record
  search in the existing Cmd-K palette, and side-by-side duplicate review over
  `donor_merge_candidates` without merging.
- Complete the route family with the per-kind detail pages and `@drawer` shell,
  party-keyed notes and activity, the relationship and task queues, and governed
  list export.

**Non-Goals:**

- Merge execution, replayable undo, or shell purge (governed by ADR-0216).
- Account claiming and legacy invitations (governed by ADR-0213 and ADR-0215).
- Multi-participant Ministry Assignments (governed by ADR-0136 and ADR-0237).
- Dropping legacy `donors` columns (`type`, `organization`, `spouse`, `notes`,
  `missionary_id`) or `donor_activities`.
- Phase 37 shared `groups` / `group_memberships`, Phase 11 custom fields and
  tag taxonomy, and Phase 27 cultivation stages.

## Decisions

### 1. Topology and data ownership

All five topology rulings are locked in ADR-0247 and are not duplicated here:

- **Parties supertype and shared-PK subtypes:** `public.parties` holds every
  person, household, organization, and unclassified ("not known") record. A
  person has no subtype table (`persons` is retired). `households` and
  `org_profiles` share the `id` of their party, identified within the tenant by
  the unique key `(tenant_id, id)`, through a kind-matched composite foreign key
  `(tenant_id, id, party_kind)`.
- **"Not known" `party_kind` (`NULL`):** `party_kind` is nullable (`TEXT` +
  `CHECK (party_kind IN ('person', 'household', 'org'))`). A trigger prevents
  changing `party_kind` once it is non-null, and refuses `'household'` on a row
  that already exists. A household party and its subtype row are created together
  from documented household evidence.
- **Merge and redirect safety:** the same-kind foreign key and
  `CHECK (merged_into_party_id IS NULL OR party_kind IS NOT NULL)` refuse a merge
  with an unknown kind at either end. `donor_merge_redirects` follows the same
  rule through each donor's party, also when a donor at either end is moved to
  another party. Both hold for direct writes, not only for commands.
- **Donor and worker binding:** `donors.party_id` (`NOT NULL`, composite
  same-tenant FK) stays the sole donor-to-party link. Triggers refuse a
  `party_kind = 'household'` party for a donor and for a ministry worker, on
  insert and on update, and a worker's party is always a person. Gifts keep a
  single legal-donor key (`donor_id`). A household may own a commitment with
  explicitly captured household intent.
- **Relationships and derived reads:** `crm_relationships` stores one canonical
  time-bound row per edge (never mirrored pairs; ended with `ended_at`).
  `crm_relationship_types` blocks derived kinds at DB (`CHECK`), API, and test
  layers. Checked read-only functions (`public.crm_relationship_list`,
  `SECURITY DEFINER` granted to `authenticated`, backed by `postgres`-only
  `SECURITY INVOKER` `private.crm_relationship_edges`,
  `private.crm_support_edges`, and `private.crm_giving_hidden`) compute supports
  under `supports_policy_v1`, open memberships from `household_members`, and
  open contacts from `org_contacts`, and union them with stored edges carrying
  provenance (ADR-0247). Derived display roles come from
  `public.crm_derived_roles(uuid, uuid)` (`SECURITY DEFINER`, granted to
  `authenticated`), exposing the frozen six-column contract
  `(tenant_id, party_id, role_key, since, until, provenance)` and never feeding
  authorization code or policies.
- **Duplicate search:** The nightly job uses stored scan IDs. A staff search
  runs in the caller's organization with `admin.crm.manage`. Both use the
  same guarded command and write only scan progress and review pairs, even
  for imported records. Each pair carries match reasons without the values.
- **Duplicate review:** `public.donor_merge_candidates` is the read source for
  side-by-side duplicate review. `crm_merge_candidates` stays dropped. The read
  runs on the caller's token. A pair is visible only when it is open, the caller
  can read both original and both surviving donors, none of them is protected,
  and the survivors are distinct. The rule holds before counting, filtering, and
  paging, for a pair asked for by its ID, for direct reads under the
  `authenticated` rights, and for duplicate warnings on a record.
  `/crm/duplicates` opens the one comparison that the Phase 4 merge workbench
  uses. Opening a pair executes no mutation; choosing a survivor and merging stay
  Phase 4's own authorized actions.

### 2. Affected apps, packages, APIs, and stores (planned)

- **Database (`supabase/migrations/`):** additive migrations and rollbacks for
  `public.parties` columns/triggers, `households`, `household_members`,
  `org_profiles`, `org_contacts`, `crm_relationship_types`, `crm_relationships`,
  derived-edge and derived-role functions, guarded SQL commands in `tenant_guard` with
  `public` wrappers, field-policy manifest entries, and function-execute grant
  fragments.
- **API (`packages/api/src/`):** party and subtype command callers, relationship
  graph read/write services, parameterized keyset list engine for kind-scoped
  CRM lists, and side-by-side duplicate candidate reader over
  `donor_merge_candidates`. Business database logic stays in `packages/api`;
  app routes stay thin.
- **Database types/hooks (`packages/database/`):** generated database types
  (`bun run db:types`) and route-backed hooks; no browser database client.
- **Admin UI (`apps/admin/app/(app)/crm/`):** `/crm`, `/crm/people`,
  `/crm/households`, `/crm/organizations`, and `/crm/churches` (the organization
  list with `org_type` pinned to church) on one list engine, using shared
  `@asym/ui` `base-maia` / `DataTableResponsive` primitives, URL-as-state, and
  Next.js App Router layout + Suspense; the CRM record search in the existing
  Cmd-K palette, which keeps its navigation and fund search; and
  `/crm/duplicates` with the shared Phase 4 comparison, where opening a pair
  executes no mutation.
- **Later tasks of this change:** per-kind detail routes + `@drawer` record
  shell, party-keyed `crm_notes`, the `crm_activity_events` timeline,
  `/crm/relationships`, `/crm/tasks`, and governed list CSV export (ADR-0212).

### 3. Security boundaries

- **Tenant isolation:** every new table carries `tenant_id NOT NULL`, composite
  `(tenant_id, id)` primary key, composite same-tenant foreign keys, `ENABLE`
  and `FORCE ROW LEVEL SECURITY`, `tenant_guard_isolation` policy, and explicit
  `REVOKE`/`GRANT` (including clearing hosted default privileges).
- **Command lane (ADR-0224):** signed-in reads run on the caller's token;
  governed mutations run as `tenant_guard`-owned `SECURITY DEFINER` SQL
  commands with `SET search_path = ''` and explicit capability checks per
  `docs/security/tenant-guard.md`. `withTenant` takes no new callers.
- **Authorization and privacy:** authorization keeps its existing sources. A
  membership-backed request uses the selected active assignment from
  `authz.memberships` with the capability, tenant, Legal Entity, subject, purpose,
  and projection checks; public, service, and operator requests keep their own
  admission rules. CRM relationships and
  derived display roles never grant or widen access (an Oxlint import gate
  forbids `packages/auth`, `packages/api/src/auth`, and
  `packages/api/src/principal` from importing derived-role or relationship-graph
  readers, and a catalog test checks SQL policies and authorization functions). Giving-derived edges require
  FINANCE visibility and honor anonymity; Member Care remains absent from every
  CRM read, count, filter, and search; a field the caller cannot read never
  produces a search match; no staff card-data entry surface is introduced
  (PRD A11).
- **One transaction per change (PRD A17):** a staff-facing change, its
  `crm_audit_events` row, and the `crm_activity_events` row it requires commit
  together or not at all.

## Risks / Trade-offs

- **Unclassified (`party_kind IS NULL`) rows in kind-scoped lists** -> Kind
  routes (`/crm/people`, `/crm/households`, `/crm/organizations`) filter strictly
  by their non-null `party_kind` while `/crm` exposes an explicit "Not known"
  filter so unclassified rows stay visible for staff triage without silent
  defaulting.
- **Read-time `UNION ALL` cost across stored and derived edges** -> Accepted in
  ADR-0247; mitigate with covering `(tenant_id, from_party_id)` and
  `(tenant_id, to_party_id)` indexes and keyset pagination.
- **Coexistence with legacy `donors` columns** -> Legacy columns (`type`,
  `organization`, `spouse`, `notes`, `missionary_id`) remain untouched during
  this change so live missionary-portal and receipt paths do not break; new
  party-spine reads treat `parties.party_kind` and subtype tables as
  authoritative once populated.

## Migration Plan And Validation

- **Expand-only additive migrations:** each schema slice ships as a forward
  migration with `SET LOCAL lock_timeout = '5s'`, named constraints, field
  policy rows, grant fragments, and a tested rollback script
  (forward -> rollback -> forward catalog equality).
- **Verification:** red-green-refactor TDD with two-tenant real-database tests
  for every new table, trigger, function, and guarded command; permanent negative
  tests for unknown-kind merge/redirect refusal, immutability, refusal of a
  household as a donor's or worker's party, derived-kind catalog rejection,
  FINANCE visibility/anonymity, Member Care exclusion, hidden duplicate pairs,
  authz import gate, and `, % ( )` keyset round-trip.
- **Rollback:** before real tenant data exists in the new tables, each slice's
  guarded rollback script reverses its objects cleanly; after real data ships,
  migrations are forward-only.
