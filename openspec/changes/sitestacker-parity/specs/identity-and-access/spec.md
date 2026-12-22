## ADDED Requirements

### Requirement: Capability Aggregation Uses One Validated Context

The current Phase 3/12 authorization target MUST resolve capabilities within one server-validated Tenant Authorization Context for the request or deferred operation.

Every clause in `openspec/contracts/identity-and-access.md#contract-af71db6fdfc6ab3f2f22` MUST apply without exception.

#### Scenario: Another active hat cannot widen this request

- **GIVEN** one human holds staff and donor assignments, including assignments in different Tenants
- **WHEN** a request resolves under one exact validated Active Tenant Assignment
- **THEN** only grant sources applicable to that selected context are aggregated before the floors
- **AND** adding or changing another membership cannot expose its resources through the current request

#### Scenario: A public context cannot become a private participant

- **GIVEN** a public context is bound to one Site and public resource
- **WHEN** a caller presents an internal grant or a private task identifier
- **THEN** the public context remains public-projection-only and the private operation is denied
- **AND** a participant capability requires its own accepted owner admission contract rather than widening the public context

#### Scenario: Deferred work re-proves the appropriate principal context

- **GIVEN** deferred member, NHI and operator operations were accepted under their respective source contexts
- **WHEN** the selected assignment, NHI owner capability or operator grant is no longer valid before execution
- **THEN** the affected operation is denied under current authority
- **AND** the guard validates the appropriate source context rather than accepting a stale union or requiring a fabricated member assignment for a service or operator

#### Scenario: The foundation remains independently scoped

- **GIVEN** the early Phase 3 registry and projection work is being qualified before the complete Phase 12 grant product
- **WHEN** its implementation and test scope are selected
- **THEN** it preserves the single-context contract and the early table deferral without depending on completion of the later whole phase
- **AND** passing those foundation tests does not claim the NHI, operator or participant integration is implemented or qualified

### Requirement: Phase 3 Role-scoped Access Uses One Projection Boundary

Phase 3 narrow-surface reads, writes and governed export MUST use one server-side, subtract-only projection decision under the validated context above.

Every clause in `openspec/contracts/identity-and-access.md#contract-1d455995bbcb2670bfe6` MUST apply without exception.

#### Scenario: An authorized donor reads and edits their own admitted profile

- **GIVEN** the current validated context permits the donor's own profile
- **WHEN** the donor reads or updates explicitly visible and editable fields
- **THEN** the server returns or accepts only those admitted fields
- **AND** a capability does not bypass field or record restrictions

#### Scenario: A missionary uses default micro-CRM supporter access bounded by tenant toggles

- **GIVEN** a direct, non-anonymous supporter gave to the missionary's assigned
  fund or project
- **WHEN** the missionary reads or updates permitted supporter fields under
  default policy or after the organization disables a specific field
- **THEN** default policy exposes normal supporter details (name, email, phone,
  mailing address, fund giving history, recurring schedule, next giving date,
  end date) and allows basic contact edits without altering donor login,
  billing, tax receipt history, or do-not-contact flags
- **AND** any field turned off by the organization's tenant field policy is
  withheld server-side, while permanent safety floors remain non-toggleable

#### Scenario: A missionary reads only their own split-gift support

- **GIVEN** a gift has three designation lines and the missionary is authorized for one
- **WHEN** the missionary reads support records
- **THEN** only the authorized line and relationship-scoped supporters are projected
- **AND** sibling designations and unrelated donors leave no row or count shadow

#### Scenario: Wrong scope and tampered fields are denied

- **GIVEN** an actor is authorized in Tenant A and Legal Entity A
- **WHEN** they request another Tenant's record, Entity B's financial record, or a non-editable field
- **THEN** the server denies the operation before read, mutation or egress
- **AND** an absent or invalid financial entity never falls back to a Tenant default

#### Scenario: Capability inspection cannot change grants

- **GIVEN** staff can inspect the Phase 3 registry and role bundles
- **WHEN** they view the foundation capability page or attempt to alter a bundle
- **THEN** the page shows the code registry read-only and rejects grant changes
- **AND** no capability table becomes an active authority source before Phase 12

### Requirement: Phase 3 Sensitive Fields Fail Closed On Every Surface

Unclassified fields, unknown or dotted field keys and unregistered surfaces MUST be omitted from donor, missionary, public and export projections.

Every clause in `openspec/contracts/identity-and-access.md#contract-055842524c3df2ad80c0` MUST apply without exception.

#### Scenario: The canonical receipt source is absent

- **GIVEN** the repository classification manifest, checked against the migrated schema, has no canonical receipt source
- **WHEN** any surface requests a reserved receipt field, including Mission Control
- **THEN** visibility, editability and exportability remain denied
- **AND** prototype aliases, permissive stored rows and donation fallbacks cannot enable access

#### Scenario: A new field remains blind outside Mission Control

- **GIVEN** a new column has no reviewed field policy
- **WHEN** authorized staff inspect it and narrow consumers request it
- **THEN** Mission Control can retain permitted operational inspection
- **AND** donor, missionary, public and export outputs omit the column

#### Scenario: An anonymous gift preserves totals without exposing identity

- **GIVEN** the source records donor-elected anonymity for a known donor
- **WHEN** a missionary or public consumer receives the admitted gift projection
- **THEN** the authorized support amount may remain visible while donor identity is masked
- **AND** authorized finance and official-facts consumers retain the legal donor

#### Scenario: Sensitive values cannot bypass classification

- **GIVEN** a caller requests processor identifiers or internal notes through a narrow surface or derived output
- **WHEN** projection runs even with an attempted policy widening
- **THEN** hard-locked identifiers and forbidden sensitive fields remain absent
- **AND** a serializer, cache or template cannot restore them

### Requirement: Phase 3 Projection Widening Requires A Distinct Human

Projection changes MUST be classified server-side as narrow, neutral or widen, distinguishing platform-baseline widening from tenant-level missionary field toggles.

Every clause in `openspec/contracts/identity-and-access.md#contract-68b53defa2b044646e7a` MUST apply without exception.

#### Scenario: A narrowing takes effect immediately

- **GIVEN** an authorized policy editor removes field visibility or exportability
- **WHEN** the server classifies and applies the change
- **THEN** subsequent projections enforce the restriction immediately
- **AND** an identifiers-only audit records the change

#### Scenario: One authorized organization admin toggles missionary supporter fields

- **GIVEN** an organization has one authorized administrator and has not opted
  into optional two-person approval for tenant field toggles
- **WHEN** that admin turns a permitted supporter field's missionary visibility
  or editability off or back on
- **THEN** the tenant field policy updates immediately with identifiers-only
  audit logging and takes effect server-side without waiting for a second human
- **AND** permanent hard-locked safety floors remain non-toggleable

#### Scenario: A platform-baseline widening waits for independent approval

- **GIVEN** an authorized platform operator proposes new platform-wide external
  visibility across tenants
- **WHEN** the request is saved and the requester tries to approve under another hat
- **THEN** it remains pending and self-approval is denied
- **AND** projections keep serving the old baseline policy until a distinct authorized human approves

#### Scenario: An approved platform widening has a stale base

- **GIVEN** a pending platform-baseline widening was reviewed against an earlier policy fingerprint
- **WHEN** the live policy changes before apply or another decision wins concurrently
- **THEN** the stale or conflicting apply is rejected without publishing
- **AND** ambiguity or an incomparable surface move cannot auto-publish as narrowing
