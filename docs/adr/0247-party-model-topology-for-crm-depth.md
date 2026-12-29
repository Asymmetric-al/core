# ADR-0247: Party-model topology for CRM depth

**Status:** Accepted target intent for Phase 9 ([AL-605](https://github.com/Asymmetric-al/core/issues/605),
[Phase 9 PRD](../prds/sitestacker-parity/phase-09-full-crm-depth-relationship-graph.md) section F1),
incorporating the 17 November 2026 amendment to
[ADR-0213](./0213-profile-claim-anchor-and-reserved-person-foundation.md) and
the owner's
[ruling of 28 December 2026](https://github.com/Asymmetric-al/core/issues/570#issuecomment-8153288183)
on unknown `party_kind`.

This record states target intent. It does not say that planned schema or UI is
built. On `develop` today, `public.parties` (without `party_kind`, lifecycle
status, tags, or merge tombstone), `public.account_links`, `donors.party_id`,
`missionaries.party_id`, `public.donor_merge_candidates`, and
`public.crm_audit_events` exist, while `public.persons`, `person_id`, and
`public.crm_merge_candidates` have been dropped. Everything else described below
is planned.

## Context

Changing party topology after real tenant data ships is one of the most
expensive mistakes in CRM engineering. Salesforce Nonprofit Success Pack's
household-account model forced a full re-platform to Nonprofit Cloud, and SAP
Customer-Vendor Integration (CVI) required multi-year migrations once customers
and vendors had diverged from Business Partners. Locking the party and
relationship topology before organizations hold large amounts of party data
avoids that retrofit.

Several adjacent decisions are already settled and are linked rather than
re-decided here:

- [ADR-0001](./0001-asym-postgres-owns-crm-truth-twenty-retired.md): Asym
  Postgres owns all CRM truth; Twenty CRM is retired.
- [ADR-0212](./0212-one-export-policy-and-shared-csv-safe-cell.md): one export
  policy and shared `csvSafeCell` govern list exports.
- [ADR-0213](./0213-profile-claim-anchor-and-reserved-person-foundation.md)
  (amended 2026-11-17): profiles stay the authentication anchor, `account_links`
  binds a login to a party in one tenant, and the reserved `persons` table and
  `person_id` columns are retired.
- [ADR-0215](./0215-guest-attribution-exact-claim-proof-and-current-access.md):
  guest attribution, exact claim proof, and current access remain separate.
- [ADR-0216](./0216-non-destructive-source-governed-replayable-donor-merge.md):
  donor and party merges are non-destructive, source-governed, and replayable.
- [ADR-0224](./0224-caller-token-server-lanes-and-sql-commands.md): signed-in
  server reads run on the caller's token and governed writes run as SQL
  commands in the command lane of
  [`docs/security/tenant-guard.md`](../security/tenant-guard.md).
- [ADR-0237](./0237-funds-and-ministry-assignments-as-interim-giving-targets.md):
  funds and ministry assignments act as interim giving targets until
  Designations exist.

Two older passages in the Phase 9 PRD are overtaken and do not govern:

1. Earlier PRD text referring to a `persons` table (`persons.id = parties.id`)
   is overtaken by the 17 November 2026 amendment to ADR-0213. A person is a row
   of `public.parties` directly.
2. Earlier PRD text naming `withTenant` for new CRM writes is overtaken by
   ADR-0224 and `docs/security/tenant-guard.md`. `withTenant` takes no new
   callers; new CRM writes use guarded commands.

## Decision

This record absorbs launch ADR candidates **1, 2, 3, 5, 7, and 8** into five
topology rulings.

### 1. Thin `parties` supertype with shared-PK subtyping; no `crm_records` and no `persons` table (PRD A1–A3, section D)

- **One CRM record table.** Asym Postgres owns all CRM truth (ADR-0001). A CRM
  record is a row of `public.parties`. There is no generic `crm_records` table.
- **No `persons` table.** A person is a row of `public.parties` directly. There
  is no `persons` table and no `person_id` column (ADR-0213). Sign-in accounts
  connect to a party through `public.account_links`. Missionaries connect
  through `party_id`.
- **`party_kind` and "not known" (`NULL`).** `public.parties` carries
  `party_kind` (planned) as `TEXT` with a named `CHECK` constraint admitting
  `'person'`, `'household'`, and `'org'`. `'group'` is reserved and not built.
  The canonical person value is `'person'`, never `'individual'`. Per the
  owner's ruling of 28 December 2026:
  - `party_kind` may be `NULL`, meaning the kind is **not known**.
  - Only a documented fact fills `party_kind`, never a guess from a default.
    These are the documented facts:
    - staff state the kind of the record;
    - the imported file states it;
    - the record is a ministry worker's, which makes it a person;
    - the donor record was created as a church, a foundation, or an
      organization.

    A row in `public.crm_person_receipts` records such a statement when staff
    or the imported file asked to create a person (clarified 28 December 2026,
    [#570](https://github.com/Asymmetric-al/core/issues/570)).

    The default value `individual` of `donors.type` is not a fact, and neither
    is a word in a name.

  - Once `party_kind` is set to a non-null value, it never changes.
  - A household is created as a household, together with its subtype row, from
    documented household evidence. A record that already exists never becomes
    one. Binding a donor or a ministry worker to a household is refused, on
    insert and on update.
  - A party whose `party_kind` is `NULL` can be neither merged nor redirected,
    neither as the merged record nor as the surviving one.
- **Shared-PK subtypes for households and organizations.** Planned `households`
  and organization subtype tables share the party's `id`. Within a tenant the
  party is identified by its existing unique key `(tenant_id, id)`, and the
  subtype row references it through a kind-matched composite foreign key
  `(tenant_id, id, party_kind)` to `public.parties (tenant_id, id, party_kind)`.
  A subtype row IS its party, never a second record. A household membership or an
  organization contact is no subtype: each row has an `id` of its own and
  composite same-tenant foreign keys to its two parties.
- **Churches are organizations.** Church is not a `party_kind`. A church is an
  organization (`party_kind = 'org'`) with `org_type = 'church'` on the
  organization subtype, where `org_type` is `TEXT` with a named `CHECK`
  constraint over `'church'`, `'school'`, `'foundation'`, `'business'`,
  `'daf_sponsor'`, `'partner'`, and `'agency'`.
- **Donor binding.** Every donor has exactly one party through `donors.party_id`
  (`NOT NULL`, composite `(tenant_id, party_id)` FK to `public.parties`, already
  enforced on `develop`). There is no second donor key on gifts. A household is
  never the legal donor on a gift and cannot be a donor's party. It may own a
  commitment with explicitly captured household intent (Phase 16) and may
  receive recognition.
  `donors.party_type` and `donors.person_id` are never created. Frozen receipt
  snapshots copy the resolved `party_kind` (and `org_type` for organization
  legal donors) at issuance; a frozen copy is never live dual truth.
- **Lifecycle, tags, and tombstone (planned).**
  - `parties.lifecycle_status` is `TEXT` with a named `CHECK` constraint over
    exact values `'active'`, `'inactive'`, `'archived'`, and `'deceased'`.
    `'merged'` is not a lifecycle status; merged state is read from the
    tombstone pointer to the surviving record
    (`merged_into_party_id IS NOT NULL`). Cultivation stage belongs to Phase 27
    and is never a `lifecycle_status` value (PRD A12 guardrail).
  - `parties.tags` stores flat labels on the party spine; tag taxonomy stays in
    Phase 11.
  - `parties.merged_into_party_id` is a nullable pointer to the surviving party
    of the same tenant and the same kind, through the composite foreign key
    `(tenant_id, merged_into_party_id, party_kind)`. A row never points at
    itself. Postgres does not check such a key while one of its columns is
    empty, so `CHECK (merged_into_party_id IS NULL OR party_kind IS NOT NULL)`
    is required beside it.
  - `donor_merge_redirects` is the separate donor-level redirect. The same rule
    holds there through each donor's party, for direct writes as well as for
    commands, and also when a donor at either end is moved to another party.
- **Duplicate candidate store.** `public.donor_merge_candidates` is the store
  for possible duplicates. `crm_merge_candidates` is not extended (and was
  dropped on `develop` in `20261121030001_drop_crm_merge_candidates.sql`).
- **Party column guardrails.** `public.parties` carries zero denormalized giving
  or engagement columns; all giving-derived display reads through the supports
  policy or Phase 13 facts. No new inline contact columns are ever added to
  `public.parties` or its subtypes (enforced by migration lint).

### 2. Single canonical stored edge, never mirrored; time-bound, never deleted (PRD A4, section D)

- `crm_relationships` (planned) stores **one row per relationship**, never a
  mirrored reciprocal pair.
- Columns: composite primary key `(tenant_id, id)`, `from_party_id` and
  `to_party_id` with composite same-tenant foreign keys to `public.parties`,
  `relationship_type_id`, optional `relationship_role`, `started_at`, and
  `ended_at`.
- Relationships are time-bound and ended by setting `ended_at`; rows are never
  hard-deleted.
- Active uniqueness uses a partial unique index on active
  `(tenant_id, from_party_id, to_party_id, relationship_type_id)` for ordinary
  families. For the staff-assignment family, active identity is narrowed to
  exact tenant-scoped role-qualified identity per Phase 27 D30 while keeping the
  one-primary header rule independent. Covering indexes exist on
  `(tenant_id, from_party_id)` and `(tenant_id, to_party_id)`.

### 3. Seeded relationship-type catalog; derived kinds structurally blocked (PRD A5, section D)

- `crm_relationship_types` (planned) is a seeded data catalog carrying `key`,
  forward and inverse labels, allowed endpoint kinds, and `is_system`.
- Derived kinds (supports, household membership, organization contacts) are
  structurally blocked from the stored catalog by three layers: database
  `CHECK` constraint, API rejection, and automated test.
- Relationship types are never hard-coded in an app page. In Phase 9 the catalog
  changes through migrations and seed only; staff-facing catalog management
  waits for Phase 11/12.
- The seeded catalog includes the staff-assignment family (staff person to any
  party, with `relationship_role` values such as `donor_rep`, `regional_rep`,
  `church_relations`, and `mobilizer`). Asks and gift-level facts (such as DAF
  gift recommendations) are never party edges.

### 4. Derived edges and derived roles are read-only functions and never grant permissions (PRD A6–A7, section D)

- **Derived edges.** Checked read-only functions (`public.crm_relationship_list`)
  derive supports, open household memberships from `household_members`, and open
  organization contacts from `org_contacts`. They replace the SQL views planned
  here (amended 29 December 2026,
  [#608](https://github.com/Asymmetric-al/core/issues/608)): the catalog gate
  allows no staff rights on a view, and
  [#3859](https://github.com/Asymmetric-al/core/pull/3859) restricts direct
  reads of giver IDs. Those source tables own the time-bound records; no derived
  edge is stored in `crm_relationships`. Derived and stored edges meet in one
  `UNION ALL` read surface with provenance labels and stable keyset pagination.
- **Supports policy.** The supports edge follows a named, versioned policy
  (`supports_policy_v1`: a settled gift in the last 365 days that is still
  positive after refunds, or an active monthly gift that Core manages itself
  and that has a next payment date) displayed on the edge with provenance.
  Pledges with a fixed total count once something marks them as qualifying;
  today nothing does. Unknown or stale provider control never appears as
  healthy current recurring support, and promises never enter cash-received
  totals.
- **FINANCE visibility and anonymity.** Giving-derived edges inherit FINANCE
  visibility and respect donor anonymity. Both are enforced by permanent
  negative tests.
- **Derived display roles.** Roles (`donor`, `missionary`, `board_member`,
  `volunteer`, `reference`, `staff`, `partner`) are derived display roles read
  from the checked read-only function `public.crm_derived_roles` in place of a
  SQL view for the same catalog-gate reason (amended 29 December 2026,
  [#609](https://github.com/Asymmetric-al/core/issues/609)), over ledger facts,
  records, `account_links` plus active `authz.memberships`, edges, and the
  `partner` tag on organizations. Stored `party_roles` tables and role-instance
  edges are rejected.
- **Frozen function contract.** The `public.crm_derived_roles` output shape
  `(tenant_id, party_id, role_key, since, until, provenance)` is a frozen
  six-column contract verified by catalog and API tests.
- **Authorization boundary.** `authz.memberships` remains the source of a
  person's roles in a tenant. A membership-backed request uses the selected
  active assignment and the existing capability, tenant, Legal Entity, subject,
  purpose, and projection checks. Public, service, and operator requests keep
  their own admission rules. **CRM relationships and derived display roles never
  grant access and never widen an existing grant.** An Oxlint import gate
  prevents `packages/auth`, `packages/api/src/auth`, and
  `packages/api/src/principal` from importing derived-role or relationship-graph
  readers, paired with SQL policy checks and runtime negative tests.
- `applicant` is a reserved mobilization domain table, not a role row.

### 5. Groups guardrail: `household_members` grandfathered once; future group kinds wait for Phase 37 (PRD A8)

- `household` is a `party_kind`. `household_members` (planned, time-bound with
  `started_at`/`ended_at`, never deleted) is grandfathered for that one kind
  forever as a receipt-compliance construct, never as a template for other group
  kinds.
- All future group kinds (`team`, `region`, `committee`, `circle`) enter as new
  `party_kind` values with one shared `groups` subtype and one
  `group_memberships` table, built by Phase 37 and not before.
- The read-time `UNION` cost across `household_members`, `group_memberships`,
  and `org_contacts` is accepted. Legacy `support_teams` stays noted for
  Phase 37.

## Standing invariants

These invariants bind every migration, command, and surface built on this
topology and are never weakened:

- **Tenant isolation and guarded commands.** Every table with `tenant_id` uses a
  composite `(tenant_id, id)` key, composite same-tenant foreign keys,
  `ENABLE` and `FORCE ROW LEVEL SECURITY`, the `tenant_guard_isolation` policy,
  and explicit `REVOKE`/`GRANT`. Server work follows ADR-0224 and the command
  lane of `docs/security/tenant-guard.md`. `withTenant` takes no new callers.
- **One transaction per change (PRD A17).** A staff-facing CRM change, its
  `crm_audit_events` row, and the `crm_activity_events` row it requires commit
  together or not at all.
- **Member Care exclusion.** `member_care_private_notes` and Member Care cases
  remain sealed by RLS and structurally absent from general CRM notes,
  relationships, timeline, Overview, and search (zero care-case existence
  leakage).
- **Payment-data guardrail (PRD A11).** Asym never stores, logs, or processes
  raw card or bank-account details. Phase 9 permits no staff card-data entry
  surface; only read-only Stripe payment-instrument metadata through exact
  scoped bindings is permitted, with donor updates reserved for a secure-link
  socket.
- **Export governance.** List CSV export routes through ADR-0212 (one export
  policy, shared `csvSafeCell`, consent gate, and audit).

## Best-practice grounding and rejected alternatives

This topology follows Martin Fowler's _Party_ and _Accountability_ patterns with
Len Silverston's tier-selection discipline, Salesforce Nonprofit Cloud's
`PartyRoleRelation` and CiviCRM's `relationship_type` for the typed single-edge
catalog, CiviCRM's non-polymorphic note and activity discipline, and Stripe's
PCI SAQ-A guidance.

Rejected alternatives map directly to documented failure modes:

- **Generic `crm_records` table:** rejected; duplicates the party spine and
  recreates the NPSP re-platform problem.
- **Household account absorbing persons:** rejected; breaks individual giving
  and identity lineage (the NPSP-to-Nonprofit-Cloud failure mode).
- **Separate `persons` table beside `parties`:** rejected; reintroduces a dual
  person/party bridge (retired by ADR-0213).
- **Defaulting unknown `party_kind` to `'person'`:** rejected; misclassifies
  imported churches, organizations, and households as people and obscures which
  rows still need classification (owner ruling, 28 December 2026).
- **Mirrored reciprocal edge rows:** rejected; NPSP-style mirrored pairs drift
  out of sync on updates and end-dates.
- **Stored `party_roles` table:** rejected; SAP-style stored roles drift from
  source facts and invite accidental authorization checks.
- **Role-instance edges:** rejected; Oracle TCA-style role-instance graphs add
  indirection without solving a real missions-CRM need.
- **Storing `'merged'` or cultivation stages in `lifecycle_status`:** rejected;
  conflates tombstone lineage and Phase 27 donor development with record
  lifecycle.
- **Contact normalization now:** rejected; `donors.email` remains coupled to
  Phase 4 claiming, consent, and dedupe contracts (Phase 4 `contact_points`
  reservation stands).
- **Persisted `crm_record_timeline_items`:** rejected; duplicates source truth
  and drifts from ledger, note, and task facts.
- **Per-group-kind membership tables modeled on `household_members`:** rejected;
  fragments group queries before Phase 37 introduces shared `groups`.

## Launch ADR candidate dispositions (PRD section F)

| Candidate(s)                                           | Disposition               | Where recorded                                                    |
| ------------------------------------------------------ | ------------------------- | ----------------------------------------------------------------- |
| 1, 2, 3, 5, 7, 8                                       | Absorbed into this record | Decisions 1–5 above                                               |
| 11 ("Twenty remains a provider behind Asym contracts") | Superseded                | [ADR-0001](./0001-asym-postgres-owns-crm-truth-twenty-retired.md) |
| 4, 6, 9, 10, 12, 13                                    | Below the ADR bar         | Remain PRD rulings and inherited seams in the Phase 9 PRD         |

## Consequences

- Phase 7 and Phase 9 build on the live `public.parties` table on `develop`
  without re-creating `persons` or adding `donors.party_type`.
- Imports and legacy paths that lack a documented kind leave `party_kind` as
  `NULL` until staff or a documented source classifies the party. The database
  refuses a merge or redirect with an unknown kind at either end.
- Every future relationship screen, derived read, and staff list reads one
  tenant-scoped party spine and one `UNION ALL` graph surface with explicit
  provenance and caller-token or guarded-command enforcement.
- Structural CI checks (authz import gate, derived-roles schema-shape test,
  no-inline-contact migration lint, and cross-tenant negative tests) become
  permanent build gates as those slices ship.

## Related contracts

- [Phase 9 PRD: Full CRM Depth & Relationship Graph](../prds/sitestacker-parity/phase-09-full-crm-depth-relationship-graph.md)
- [ADR-0001: Asym Postgres owns all CRM truth; Twenty CRM is retired](./0001-asym-postgres-owns-crm-truth-twenty-retired.md)
- [ADR-0212: One export policy and shared csvSafeCell](./0212-one-export-policy-and-shared-csv-safe-cell.md)
- [ADR-0213: Profile claim anchor and reserved typed person foundation](./0213-profile-claim-anchor-and-reserved-person-foundation.md)
- [ADR-0215: Guest attribution, exact claim proof and current access](./0215-guest-attribution-exact-claim-proof-and-current-access.md)
- [ADR-0216: Non-destructive, source-governed replayable donor merge](./0216-non-destructive-source-governed-replayable-donor-merge.md)
- [ADR-0224: Human server work runs on the caller's token, and governed writes are SQL commands](./0224-caller-token-server-lanes-and-sql-commands.md)
- [ADR-0237: Funds and ministry assignments are the interim giving targets](./0237-funds-and-ministry-assignments-as-interim-giving-targets.md)
- [Tenant guard and command lane](../security/tenant-guard.md)
- [ADR identity registry](./registry.md)
- OpenSpec change: [`add-crm-people-model-and-relationship-graph`](../../openspec/changes/add-crm-people-model-and-relationship-graph/proposal.md)
