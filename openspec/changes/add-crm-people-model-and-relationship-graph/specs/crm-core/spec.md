# Delta for CRM Core

## ADDED Requirements

### Requirement: People, Households, And Organizations Share One Party Spine

A CRM person MUST be a row of `public.parties` with no `persons` table or `person_id` column, and sign-in accounts MUST connect through `account_links`. Households and organizations MUST be shared-PK subtype rows of `parties`, with churches modeled as `org_type = 'church'`. Every donor MUST reference one non-household party with no second donor key on gifts. Merged state MUST derive from the surviving-record tombstone, never from `lifecycle_status`.

#### Scenario: Person and donor bind directly to parties without a persons table

- GIVEN a tenant creates or loads a person who also has a donor row and a sign-in account
- WHEN the system resolves the person's identity records
- THEN the person is a row of `public.parties` with `party_kind = 'person'` and no `persons` table or `person_id` column exists
- AND `donors.party_id` references that party through a composite same-tenant foreign key
- AND the sign-in account links to that party through `public.account_links`

#### Scenario: Household and organization subtypes share the party ID and enforce kind match

- GIVEN a tenant creates a household or an organization subtype row
- WHEN the subtype row is written
- THEN its primary key `(tenant_id, id)` equals the owning `public.parties` row's `(tenant_id, id)`
- AND a subtype row referencing a missing party or a party of a different `party_kind` is rejected

#### Scenario: Church is modeled as an organization subtype

- GIVEN staff or an import records a church in a tenant
- WHEN the church party is stored
- THEN `public.parties.party_kind` is `'org'` and the organization subtype carries `org_type = 'church'`
- AND `'church'` is rejected as a `party_kind` value

#### Scenario: Household cannot act as a legal donor on a gift

- GIVEN a party exists with `party_kind = 'household'`
- WHEN any write attempts to bind a donor row to that household party or add a second donor key to a gift
- THEN the database rejects the household donor binding
- AND gifts retain a single hard-credit legal donor key (`donor_id`)

#### Scenario: Merged state reads from the tombstone and lifecycle status stays closed

- GIVEN a party has `lifecycle_status` constrained to `active`, `inactive`, `archived`, and `deceased`
- WHEN a write attempts to store `'merged'` or a cultivation stage value in `lifecycle_status`
- THEN the write is rejected by the named CHECK constraint
- AND merged state is determined solely by `merged_into_party_id IS NOT NULL` pointing to a surviving same-tenant party

#### Scenario: Party spine tables enforce tenant isolation and column guardrails

- GIVEN two tenants A and B each hold party, household, and organization rows
- WHEN a caller scoped to tenant A reads or invokes a guarded command targeting a tenant B party
- THEN FORCE RLS and composite tenant foreign keys return no tenant B rows and refuse cross-tenant writes
- AND `public.parties` and its subtypes contain zero denormalized giving columns and zero new inline contact columns

### Requirement: Party Kind May Remain Not Known Until Documented

`parties.party_kind` MUST admit `'person'`, `'household'`, `'org'`, or `NULL` (not known), with `'group'` reserved and rejected. Only a documented fact MUST set `party_kind`, never a guess from a default. Once set to a non-null value, `party_kind` MUST NOT change, and an existing record MUST NOT become a household. A party whose kind is not known MUST NOT be merged or redirected as either source or surviving target.

#### Scenario: Undocumented record keeps party_kind as not known

- GIVEN a party is created from an import or legacy source that carries no documented kind
- WHEN the party row is stored
- THEN `parties.party_kind` remains `NULL` rather than defaulting to `'person'`
- AND no subtype row is created until a documented kind is recorded

#### Scenario: Documented classification sets party_kind once and makes it immutable

- GIVEN a party has `party_kind IS NULL`
- WHEN an authorized guarded command records a documented fact setting `party_kind` to `'person'` or `'org'`
- THEN the classification is stored
- AND any subsequent update attempting to change `party_kind` to another value or back to `NULL` is rejected

#### Scenario: Existing record never becomes a household

- GIVEN a party already exists, with or without a known kind
- WHEN a write attempts to set its `party_kind` to `'household'`
- THEN the write is rejected
- AND a household exists only when its party and its `households` row are created together

#### Scenario: Unclassified party cannot be merged or redirected

- GIVEN a party has `party_kind IS NULL`
- WHEN a merge or redirect operation names that party as either the merged-away record or the surviving record
- THEN the operation is refused
- AND no `merged_into_party_id` pointer or redirect is written

#### Scenario: Reserved or non-canonical party_kind values are rejected

- GIVEN a write attempts to set `parties.party_kind` to `'group'` or `'individual'`
- WHEN the constraint evaluates the row
- THEN the write is rejected by the `party_kind` CHECK constraint

### Requirement: Relationship Graph Uses Single Time-Bound Edges And Derived Views

Stored relationships MUST use one canonical time-bound row per edge in `crm_relationships`, ended rather than deleted, never mirrored pairs, typed by a seeded `crm_relationship_types` catalog that blocks derived kinds. Supports (`supports_policy_v1`), `household_members`, and `org_contacts` MUST be `security_invoker` views with provenance. Derived edges and derived display roles MUST NOT grant permissions; `authz.memberships` alone grants permissions.

#### Scenario: Stored edge writes one canonical row and ends without deleting

- GIVEN an authorized staff caller adds a relationship between two same-tenant parties using a seeded stored type
- WHEN the guarded command commits
- THEN exactly one row is stored in `crm_relationships` with no mirrored reciprocal row
- AND ending the relationship sets `ended_at` while retaining the historical row

#### Scenario: Derived edge kind is structurally blocked from the stored catalog

- GIVEN an attempt is made to insert a derived kind (supports, household membership, or organization contact) into `crm_relationship_types` or `crm_relationships`
- WHEN the database constraint or API validates the write
- THEN the write is rejected at both the database CHECK layer and the API layer

#### Scenario: Giving-derived supports edges respect FINANCE visibility and anonymity

- GIVEN a donor has a qualifying settled gift or commitment under `supports_policy_v1`
- WHEN staff views the unified `UNION ALL` relationship surface
- THEN the supports edge is returned as a derived view row carrying provenance and policy version `supports_policy_v1`
- AND callers without FINANCE visibility see no giving-derived edges and anonymous donor identities stay masked

#### Scenario: Derived edges and derived display roles never grant permissions

- GIVEN a party appears in `household_members`, `org_contacts`, `crm_relationships`, or the derived-roles view `(party_id, role_key, since, until, provenance)`
- WHEN authorization evaluates portal, staff, or data access for a login
- THEN `authz.memberships` alone determines permissions
- AND `packages/auth` has zero import dependency on the derived-roles view

#### Scenario: Household memberships stay grandfathered and future groups wait for Phase 37

- GIVEN `household_members` stores time-bound person-to-household memberships
- WHEN a caller requests group memberships for non-household group kinds such as teams or committees
- THEN no separate group membership tables exist before Phase 37
- AND `household_members` accepts only household parties and person members within the same tenant

#### Scenario: Member Care records remain excluded from the relationship graph

- GIVEN a worker has a Member Care record or private care note
- WHEN any staff user reads stored or derived CRM relationships
- THEN no Member Care row, count, or existence indicator appears in the relationship graph

### Requirement: Possible Duplicates Are Shown Side By Side Without Merging

Possible duplicate donor pairs MUST be stored in `donor_merge_candidates` within one tenant; `crm_merge_candidates` MUST NOT be extended. Staff MUST be able to inspect candidate pairs side by side with match signals inside their tenant without executing a merge, undo, or purge. Candidate pairs MUST never auto-merge or span tenants.

#### Scenario: Staff compares possible duplicate pairs side by side without merging

- GIVEN tenant A has an open `donor_merge_candidates` pair with match signals
- WHEN an authorized staff member of tenant A opens duplicate review
- THEN both candidate records and their differing fields and match signals are displayed side by side
- AND no merge, undo, or shell purge executes from this review

#### Scenario: Unclassified candidate record is flagged as not mergeable

- GIVEN a `donor_merge_candidates` pair includes a party whose `party_kind` is `NULL`
- WHEN staff inspects the pair side by side
- THEN the record is labeled as having an unknown kind that cannot be merged or redirected until classified from a documented fact

#### Scenario: Candidate pairs cannot cross tenants or auto-merge

- GIVEN tenant A and tenant B each hold donors and parties
- WHEN duplicate detection or staff review runs
- THEN cross-tenant candidate pairs are rejected by composite same-tenant foreign keys
- AND tenant A staff sees zero tenant B candidates and no pair auto-merges
