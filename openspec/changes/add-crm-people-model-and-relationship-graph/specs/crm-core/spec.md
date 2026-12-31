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
- THEN its key `(tenant_id, id)` equals the `(tenant_id, id)` of its `public.parties` row
- AND a subtype row referencing a missing party or a party of a different `party_kind` is rejected

#### Scenario: Church is modeled as an organization subtype

- GIVEN staff or an import records a church in a tenant
- WHEN the church party is stored
- THEN `public.parties.party_kind` is `'org'` and the organization subtype carries `org_type = 'church'`
- AND `'church'` is rejected as a `party_kind` value

#### Scenario: Household is never a legal donor or a ministry worker

- GIVEN a party exists with `party_kind = 'household'`
- WHEN a write binds a donor row or a ministry worker row to that party, on insert or on update
- THEN the database refuses the write
- AND gifts retain a single hard-credit legal donor key (`donor_id`)
- AND the household may still own a commitment with explicitly captured household intent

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

- GIVEN a party has `party_kind IS NULL` and no other documented fact contradicts the new kind
- WHEN an authorized guarded command records a documented fact setting `party_kind` to `'person'` or `'org'`
- THEN the classification is stored
- AND any subsequent update attempting to change `party_kind` to another value or back to `NULL` is rejected

#### Scenario: A ministry worker's record is a person

- GIVEN `missionaries.party_id` references a party of the same tenant, whether or not its kind has been filled yet
- WHEN a write classifies that party as an organization, or binds a ministry worker to an organization
- THEN the database refuses the write, also when both happen at the same moment
- AND the binding itself documents that the party is a person

#### Scenario: Existing record never becomes a household

- GIVEN a party already exists, with or without a known kind
- WHEN a write attempts to set its `party_kind` to `'household'`
- THEN the write is rejected
- AND a household exists only when its party and its `households` row are created together

#### Scenario: Unclassified party cannot be merged or redirected

- GIVEN a party has `party_kind IS NULL`
- WHEN a guarded command or a direct write names that party, or a donor of that party, as the merged or the surviving record in `merged_into_party_id` or `donor_merge_redirects`
- THEN the database refuses the write
- AND no pointer or redirect is stored
- AND a donor at either end of a stored redirect cannot be moved to a party whose kind is not known or differs from the other end

#### Scenario: Reserved or non-canonical party_kind values are rejected

- GIVEN a write attempts to set `parties.party_kind` to `'group'` or `'individual'`
- WHEN the constraint evaluates the row
- THEN the write is rejected by the `party_kind` CHECK constraint

### Requirement: Relationship Graph Uses Single Time-Bound Edges And Derived Reads

Stored relationships MUST use one time-bound row per edge in `crm_relationships`, ended rather than deleted, never mirrored, typed by a seeded catalog that blocks derived kinds. Checked read-only functions MUST derive supports (`supports_policy_v1`), open `household_members`, and open `org_contacts`, combined with stored edges in one `UNION ALL` with provenance. Relationships and derived display roles MUST NOT grant or widen access.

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

- GIVEN a donor has a qualifying settled gift or active monthly gift under `supports_policy_v1`
- WHEN staff list that donor's relationships through `public.crm_relationship_list`
- THEN the supports edge is returned as a derived row carrying provenance and policy version `supports_policy_v1`
- AND callers without FINANCE visibility see no giving-derived edges and anonymous donor identities stay masked

#### Scenario: Derived edges and derived display roles never grant permissions

- GIVEN a party appears in `household_members`, `org_contacts`, `crm_relationships`, `public.crm_relationship_list`, or `public.crm_derived_roles` with frozen columns `(tenant_id, party_id, role_key, since, until, provenance)`
- WHEN authorization evaluates portal, staff, or data access for a membership-backed request
- THEN the decision uses the selected active assignment and the existing capability, tenant, Legal Entity, subject, purpose, and projection checks
- AND no CRM relationship or derived display role grants access or widens an existing grant
- AND `packages/auth`, `packages/api/src/auth`, and `packages/api/src/principal` have zero import dependency on derived-role or relationship-graph readers, and SQL policies and authorization functions do not call them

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

Possible duplicate donor pairs MUST be stored in `donor_merge_candidates` within one tenant and MUST NOT merge by themselves. An open pair MUST be visible only when the caller can read both original donors and both surviving donors, none of them is protected, and the survivors are distinct. Every other pair MUST look like one that does not exist. Comparing a pair MUST show only permitted fields and approved match explanations and MUST NOT execute a merge, undo, or purge.

#### Scenario: Searching one organization files only undecided pairs

- GIVEN two eligible records have matching names and a shared phone number
- WHEN a scheduled search or authorized staff search runs for that organization
- THEN the search files one open pair unless it was already filed or the records were declared separate
- AND a rejection or a declaration that the records are separate follows both survivors after a merge
- AND an open search pair leaves an import reversible until staff decide the pair

#### Scenario: Staff compares possible duplicate pairs side by side without merging

- GIVEN tenant A has an open `donor_merge_candidates` pair whose original donors resolve to two distinct surviving donors, and the caller can read all of them and none is protected
- WHEN an authorized staff member of tenant A opens the pair
- THEN both records are displayed side by side with the differing fields that the caller can read on the records themselves and with approved match explanations
- AND no merge, undo, or shell purge executes from this review

#### Scenario: A pair that the caller may not see leaves no trace

- GIVEN an open pair in which an original or a surviving donor is protected or not readable by the caller, or both original donors resolve to one survivor
- WHEN the caller opens duplicate review, asks for the pair by its ID, reads the candidates directly with the rights of signed-in staff, or opens a record of the pair
- THEN the pair is absent from the list, its count, its pages, its filter options, and the duplicate warnings of the record
- AND asking for its ID gives the same answer as an ID that does not exist
- AND no name, identifier, or match signal of the pair is returned

#### Scenario: Unclassified candidate record is flagged as not mergeable

- GIVEN a `donor_merge_candidates` pair includes a party whose `party_kind` is `NULL`
- WHEN staff inspects the pair side by side
- THEN the record is labeled as having an unknown kind that cannot be merged or redirected until classified from a documented fact

#### Scenario: Candidate pairs cannot cross tenants or auto-merge

- GIVEN tenant A and tenant B each hold donors and parties
- WHEN duplicate detection or staff review runs
- THEN cross-tenant candidate pairs are rejected by composite same-tenant foreign keys
- AND tenant A staff sees zero tenant B candidates and no pair auto-merges
