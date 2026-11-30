# Delta for Contribution Operations

## ADDED Requirements

### Requirement: Organization-Level Fund Figures Use The One Effective-Amount Source

Every Mission Control organization-level fund figure across Reports, fund grids, Home shortcuts, and Contribution Hub MUST derive from the one WP8b SQL effective-amount view over immutable posted lines, corrections, refunds, and lost disputes. Figures MUST exclude fee-cover lines, sum by gift date, keep mixed currencies and awaiting-review staged totals separate, and MUST NOT read `funds.current_amount`, diverge from Reports, or present an available balance.

#### Scenario: Reports, Home shortcuts, and Contribution Hub show one consistent period net giving figure

- GIVEN an organization-level fund has posted gift lines, an append-only correction, a partial refund, and a lost dispute
- WHEN authorized staff view that fund on Reports, in the Home shortcut strip, and in Contribution Hub
- THEN every screen reports identical period net giving computed from the one WP8b effective-amount view by gift date
- AND no figure reads stale `funds.current_amount`, builds a second diverging total query, or labels net giving as an available balance

#### Scenario: Mixed currencies and awaiting-review gifts stay separated

- GIVEN an organization-level fund has posted gifts in two currencies and an unposted paid gift awaiting review
- WHEN authorized staff inspect the fund's summary card or Reports view
- THEN the currencies are never summed into one combined total and a mixed-currency notice is shown
- AND the awaiting-review figure reads only staged allocations separately from posted period net giving

### Requirement: Organization-Level Fund Lifecycle Writes Are Governed And Audited

Every create, edit, visibility change, shortcut-pin change, and close of an organization-level fund MUST execute through a tenant-scoped governed SQL command checking `contributions.manage_settings` and writing an audit event with actor, tenant, fund ID, and before/after summary. Hiding a listed organization-level fund or closing an organization-level fund MUST require a non-blank reason, and any fund with gift history MUST NOT be deleted.

#### Scenario: An organization administrator creates, edits, lists, or pins an organization-level fund

- GIVEN an actor whose active assignment holds `contributions.manage_settings`
- WHEN they create, rename, list, or pin an organization-level fund within the curated shortcut cap
- THEN the governed `tenant_guard` SQL command persists the change atomically under the caller's tenant
- AND an audit event records actor, tenant, fund ID, action, and before/after summary

#### Scenario: Hiding a listed fund or closing a fund requires a non-blank reason

- GIVEN an organization administrator attempts to change a `listed` organization-level fund to `hidden` or close an organization-level fund
- WHEN the request omits a reason or supplies only whitespace
- THEN the server and SQL command reject the write without changing the fund
- AND when a non-blank reason is supplied, the change succeeds and the audit event stores that reason with before/after summary

#### Scenario: Direct table writes and deleting a fund with history are refused

- GIVEN an organization-level fund exists in a tenant
- WHEN a signed-in user attempts a direct table write to `public.funds` or an administrator attempts to delete a fund with gift history
- THEN the database rejects the direct write and the governed command refuses deletion of any fund with history

## MODIFIED Requirements

### Requirement: Mission Control Contribution Operations Has Gift-First And Donor-First Entry Points

Mission Control MUST support contribution operations from both a gift-first
Contribution Hub entry point and a donor-first CRM record entry point.

The Contribution Hub is the primary gift-first search and operations surface.
The donor CRM record is the primary donor-first contribution context. The two
surfaces MAY use different layouts, but they MUST show the same canonical gift
truth and use the same server-side contribution action layer. Fund shortcuts
MUST lead into this same hub.

#### Scenario: Staff investigates by gift context

- GIVEN a finance staff user searches by gift date, donor, provider id,
  payment method, derived receipt/document/delivery outcome, refund state,
  fund, missionary, or related contribution field
- WHEN the user opens a contribution from the Contribution Hub
- THEN Mission Control shows a complete contribution detail
- AND actions from that detail use the shared Contribution Operations Core

#### Scenario: Staff investigates by donor context

- GIVEN a staff user is already viewing a donor CRM record
- WHEN the user opens that donor's gift history
- THEN staff can perform contribution operations without leaving the donor
  context
- AND those actions use the same Contribution Operations Core as the
  Contribution Hub

#### Scenario: Finance staff drills into an organization-level fund from Reports, Home, or Mod+K

- GIVEN a finance staff member selects an organization-level fund shortcut on Reports, on Home, or in `Mod+K`
- WHEN they follow View gifts into the Contribution Hub filtered to that Fund ID
- THEN Mission Control displays canonical gifts and lines for that fund and permits authorized review or append-only reallocation under the Closed Fund Rule
- AND posted financial rows remain immutable and reserved fee-cover lines cannot be moved

### Requirement: Staff Contribution Search Supports Gift Operations

The Contribution Hub MUST support gift-first contribution search and filtering for operational investigation. Fund filtering MUST support an organization-level funds filter and exact Fund ID filtering across posted allocation lines rather than legacy header fund fields, excluding reserved fee-cover lines from ordinary fund filters.

Every clause in `openspec/contracts/contribution-operations.md#contract-2683929f9007c62a7463` MUST apply without exception.

#### Scenario: Staff has incomplete donor information

- GIVEN a donor contacts support with only phone, address, last four, or a
  Stripe identifier
- WHEN staff searches in the Contribution Hub
- THEN the product gives staff a gift-first path using safe contact and payment
  summary inputs without needing to leave Mission Control
- AND Stripe identifier lookup is available only when the staff user has
  `contributions.use_provider_actions`

#### Scenario: Staff filters Contribution Hub by organization-level funds or exact Fund ID

- GIVEN posted gifts include single-line and split-line gifts allocated to organization-level funds with null legacy header `fund_id`
- WHEN authorized staff apply the Organization funds filter chip or filter by `?fundId=<id>`
- THEN Contribution Hub returns every matching gift based on its posted allocation lines
- AND totals and counts match Reports for the same filter scope

#### Scenario: Reserved fee-cover lines stay excluded from ordinary fund filters

- GIVEN a posted gift allocates its gift line to a missionary and its fee-cover line to the Legal Entity's reserved `fee_cover` fund
- WHEN staff apply the Organization funds filter in Contribution Hub
- THEN that gift does not match as an organization-level fund gift
