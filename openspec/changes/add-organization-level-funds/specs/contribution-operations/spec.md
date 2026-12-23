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

### Requirement: Staff See And Close Every Kind Of Fund

Mission Control MUST list every fund but the ones Core uses itself. The governed close command MUST close missionary, project, campaign and other funds too, and MUST refuse a fund Core uses itself. Creating, editing, visibility, codes and shortcuts stay with organization-level funds.

#### Scenario: Staff see and close every kind of fund

- GIVEN an organization with organization-level, missionary, project, campaign and other funds
- WHEN an administrator opens Funds
- THEN every fund but the ones Core uses itself is listed with its kind, and a fund of another kind shows its restriction as not recorded
- AND a missionary fund carries the worker's staff name and its fund code, never the stored fund name
- AND every open fund can be closed with a reason

### Requirement: Every Fund Has A Stable Code

The fund ID or the ministry assignment ID is what Phase 13 calls the Designation, and the fund's code is its readable, stable name. Every row of `public.funds` MUST have a `fund_code` that is unique in its organization. The code is 1 to 64 characters of `a-z`, `0-9`, `.`, `_`, `:` and `-`, and starts with a letter or a number. A new fund MUST get a code made only from its own ID, whoever inserts it.

#### Scenario: A fund is created by any path

- GIVEN a fund is inserted by a staff command, an import, provisioning or the seed without a code
- WHEN the row is saved
- THEN its code is made from the whole of its own ID and holds neither the fund's name nor a worker's name
- AND two funds whose IDs start with the same characters have different codes

### Requirement: Staff Choose A Fund's Code Until A Record Names The Fund

Staff with `contributions.manage_settings` MUST be able to change the code of an organization-level fund through a governed, audited command until a gift, a monthly sign-up or a correction of a posted gift names the fund. The code MUST NOT be shown to donors, missionaries or the public.

#### Scenario: Staff choose a code before the first gift

- GIVEN an organization-level fund that no gift, monthly sign-up or correction names
- WHEN an actor with `contributions.manage_settings` sets a valid code that no other fund of the organization has
- THEN the code changes and an audit event records actor, tenant, fund ID and the code before and after
- AND another organization may use the same code

#### Scenario: A code that a record may already use does not change

- GIVEN a gift, a monthly sign-up or a correction of a posted gift names the fund
- WHEN staff try to change its code
- THEN the command refuses and the Funds page says that the code can no longer change

#### Scenario: A code would name a restricted worker

- GIVEN a worker whose name the organization withholds
- WHEN staff set a code that contains that worker's legal name
- THEN the command refuses with the same answer as for a code that another fund has, so the refusal does not say that the worker exists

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

The Contribution Hub MUST support gift-first search and filtering for operational investigation. Fund filtering MUST support organization-level funds and exact Fund ID filters over WP8b's one SQL effective-amount view (never legacy header fund fields), matching posted gifts with non-zero non-fee-cover effective amount after corrections.

Every clause in `openspec/contracts/contribution-operations.md#contract-f01a9e0bebccd871d18a` MUST apply without exception.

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
- THEN Contribution Hub returns every posted gift whose non-fee-cover effective amount in the filtered fund scope is non-zero in WP8b's one SQL effective-amount view (never reading legacy header `fund_id`)
- AND totals and counts match Reports for the same filter scope

#### Scenario: A full reallocation removes a gift from the source fund filter and includes it in the destination

- GIVEN a posted gift of 100 is allocated to fund A and an appended correction moves all 100 from fund A to fund B
- WHEN authorized staff filter Contribution Hub by fund A and then by fund B and compare with Reports
- THEN filtering for fund A does not return the gift and fund A's total excludes it
- AND filtering for fund B returns the gift and fund B's total includes 100
- AND the gift counts and totals in Contribution Hub equal those in Reports for both fund A and fund B

#### Scenario: A partial reallocation matches both funds with each fund's effective amount

- GIVEN a posted gift of 100 is allocated to fund A and an appended correction moves 40 to fund B while 60 remains in fund A
- WHEN authorized staff filter Contribution Hub by fund A and then by fund B and compare with Reports
- THEN filtering for fund A returns the gift with an effective amount of 60 for fund A and filtering for fund B returns the gift with an effective amount of 40 for fund B
- AND the gift counts and totals in Contribution Hub equal those in Reports for both fund A and fund B

#### Scenario: Reserved fee-cover lines stay excluded from ordinary fund filters

- GIVEN a posted gift allocates its gift line to a missionary and its fee-cover line to the Legal Entity's reserved `fee_cover` fund
- WHEN staff apply the Organization funds filter in Contribution Hub
- THEN that gift does not match as an organization-level fund gift
