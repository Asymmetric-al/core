# Platform Surfaces And User Experience Intent

## Purpose

Define durable **experience intent** for each major surface in this monorepo.
Route groups and folder names are implementation details; this spec states what
each app is for and what “good” feels like for users.

Canonical structural detail (paths, packages, diagrams) lives in
`docs/guides/architecture/overview.md` and should stay aligned with this intent.

## Requirements

### Requirement: Mission Control As The Staff Operations Surface

Mission Control SHALL be the main staff operations console and the most heavily used daily surface in the platform.

Every clause in `openspec/contracts/platform-surfaces.md#contract-d7751393e2d5158f854e` MUST apply without exception.

#### Scenario: A new capability carries operational depth

- GIVEN a feature includes staff controls, organization-wide visibility,
  exception handling, reporting impact, or administrative setup
- WHEN an agent decides where that feature belongs first
- THEN Mission Control is the primary surface unless product truth is
  explicitly changed in OpenSpec
- AND other surfaces may expose role-appropriate slices without becoming the
  conceptual home of that depth

### Requirement: Donor Portal As The Donor Self-Service Surface

The donor/supporter portal (`apps/donor`) SHALL be the unified self-service home for all non-staff, non-appointed-missionary people (`ADR-0242`, `ADR-0243`, `ADR-0245`).

Every clause in `openspec/contracts/platform-surfaces.md#contract-67d9597b2b51388a7591` MUST apply without exception.

#### Scenario: A donor wants to complete a common giving task

- GIVEN a donor wants to update a recurring gift, change a payment method, find
  a receipt, or review giving history
- WHEN an agent designs or changes the donor portal flow
- THEN the action is surfaced clearly in donor language and completed without
  staff-style setup, review queues, or operational clutter
- AND the portal remains focused on donor self-service rather than internal
  administration

### Requirement: Missionary Workspace As The Missionary Support-Raising Surface

The missionary workspace (`apps/missionary`) SHALL be the fundraising, Field Account, and communication home exclusively for appointed missionaries (mobilization applicants and short-term trip participants remain in the unified Supporter Portal until appointed, `ADR-0245`).

Every clause in `openspec/contracts/platform-surfaces.md#contract-6819f41eda9db4396a58` MUST apply without exception.

#### Scenario: A capability would add staff-style depth to the missionary experience

- GIVEN a proposal would expose the missionary surface to staff-style controls,
  broad operational setup, or organization-wide administrative detail
- WHEN an agent decides whether that capability belongs in the missionary
  workspace
- THEN the workspace keeps only the depth that directly helps missionaries raise
  support, communicate clearly, and manage what they are authorized to control
- AND the broader operational depth stays conceptually anchored in Mission
  Control

### Requirement: Public Tenant Website As The Public Ministry Surface

The public tenant website SHALL be the public face of the ministry.

Every clause in `openspec/contracts/platform-surfaces.md#contract-31f7d1c749c3160ca2b2` MUST apply without exception.

#### Scenario: A public website change starts to behave like an operational surface

- GIVEN a proposal would solve a staff or authenticated workflow by placing more
  operational depth on the public tenant website
- WHEN an agent evaluates whether it fits the public surface
- THEN they preserve the website as a branded, public-facing ministry
  experience centered on discovery, storytelling, pages, and giving
- AND they move operational depth back to staff or role-appropriate surfaces
  instead of letting the website become a public admin console

#### Scenario: A Tenant operates two branded public Sites

- GIVEN one Tenant operates two Sites with independently admitted domains,
  brands, locales, and giving entry points
- WHEN visitors discover ministry stories and give through each Site
- THEN each public experience uses its exact admitted Site presentation
- AND each accepted gift retains the correct entry-Site attribution and its
  independently resolved financial ownership and Designation

#### Scenario: A donor reviews gifts from multiple Sites

- GIVEN a donor has authorized gifts attributed to two Sites in the same Tenant
- WHEN the donor follows either Site's validated account action
- THEN the same Tenant Donor Portal Host and Tenant Donor Account Brand present
  the donor's authorized history across both Sites
- AND neither entry Site creates a separate account or reskins the account shell

### Requirement: Surface Ownership And Shared Records

The same underlying record SHALL be allowed to appear across multiple surfaces according to role and privilege without changing its conceptual home.

Every clause in `openspec/contracts/platform-surfaces.md#contract-616e264e0b6275f039e0` MUST apply without exception.

#### Scenario: A feature could live in Mission Control or the missionary workspace

- GIVEN the same record or capability could appear in both Mission Control and
  the missionary workspace
- WHEN an agent decides where it belongs first
- THEN the surface that owns the deeper operational purpose keeps conceptual
  ownership
- AND the missionary workspace carries only the role-appropriate view or action
  needed by the missionary

#### Scenario: A missionary updates public page content

- GIVEN a missionary updates a photo, bio, or page content they are allowed to
  control
- WHEN that change moves through the connected review or publication flow
- THEN the public tenant website remains the public-facing destination of the
  page experience
- AND the product does not invent a second conceptual owner for that page in a
  logged-in surface

### Requirement: Cross-Surface Continuous Flows

Important actions SHALL feel like one connected flow across public, donor, missionary, and staff experiences.

Every clause in `openspec/contracts/platform-surfaces.md#contract-d95406b37306a1b931db` MUST apply without exception.

#### Scenario: A public gift becomes part of the connected ministry flow

- GIVEN a donor gives through the public tenant website
- WHEN the donor moves into follow-up experiences
- THEN the donor sees a connected path through confirmation and donor history
- AND staff and missionary-relevant experiences reflect that same flow rather
  than acting like detached products

#### Scenario: An admin triggers a refund

- GIVEN an admin triggers a refund or similar corrective action from the staff
  operations surface
- WHEN the result affects donor-visible history or missionary-relevant support
  context
- THEN the connected surfaces reflect the new state without manual re-entry
- AND the platform does not rely on side-channel cleanup to keep the experience
  coherent

### Requirement: Coherence, Visibility, And Simplicity Across Surfaces

The major surfaces SHALL feel like one connected platform rather than separate products.

Every clause in `openspec/contracts/platform-surfaces.md#contract-343e3a6349b278d9036f` MUST apply without exception.

#### Scenario: A role should not see certain depth

- GIVEN a user does not have the role or privilege for certain operational depth
- WHEN an agent designs how that surface behaves for the user
- THEN the product hides or simplifies that depth cleanly within the intended
  surface experience
- AND the result feels purposeful rather than like missing pieces of a staff
  tool leaked into the wrong place

#### Scenario: Naming or behavior drift would make the platform feel like separate products

- GIVEN a new flow introduces different names, states, or mental models for the
  same concept across staff, donor, missionary, or public surfaces
- WHEN an agent decides whether that difference is acceptable
- THEN they push back toward shared product language and connected behavior
- AND they reject drift that would make the platform feel like separate apps
  with disconnected logic or unsynced records

### Requirement: Outbound Communications Are A Governed Platform Channel

Outbound communications — email today, additional channels as adopted — SHALL be treated as a governed channel of the connected platform rather than as a fifth surface.

Every clause in `openspec/contracts/platform-surfaces.md#contract-533b0737b78b2f4cec01` MUST apply without exception.

#### Scenario: An outbound email would diverge from surface truth

- GIVEN an outbound communication describes gift, support, or account state
- WHEN it is composed or sent
- THEN it reflects the same operational truth the platform surfaces show
- AND it does not soften, overstate, or contradict the real state for the sake
  of nicer copy

### Requirement: GraphQL Is A Shared-Record Surface Adapter

GraphQL MUST be a shared-record surface adapter for records that already have a conceptual home on donor, missionary, or staff surfaces.

Every clause in `openspec/contracts/platform-surfaces.md#contract-e1ca9b06ec79371872aa` MUST apply without exception.

#### Scenario: A GraphQL Gift uses the same begin command as HTTP

- WHEN GraphQL `createDonation` starts a Gift
- THEN it calls the Gift Intake Begin Command
- AND it does not name `begin_donation_saga` in the Yoga handler
- AND HTTP donate and donations use the same command

#### Scenario: A GraphQL Ministry Update reaction uses the shared command

- WHEN GraphQL like, unlike, pray, or unpray runs
- THEN it calls the Ministry Update Reaction Command
- AND HTTP like, prayer, and fire adapters use the same command
- AND GraphQL does not expose fire

#### Scenario: GraphQL comments stay a real write

- WHEN GraphQL `addComment` runs
- THEN it calls the Ministry Update Comment Command
- AND it selects and maps the comment after the command returns
- AND HTTP comments POST remains a read-only demo no-op

### Requirement: Agent Programmatic Access Through Remote MCP And CLI Is First-Class

Core SHALL expose a governed Remote Multi-Tenant MCP Server and an Agent-Native CLI (`asym`) with an official `SKILL.md` / `llms.txt` discovery pack as first-class programmatic channels over the same canonical domain commands and projections used by the web surfaces.

Every clause in `openspec/contracts/platform-surfaces.md#contract-bb281beae0bf39ee1581` MUST apply without exception.

#### Scenario: An external agent discovers and runs a safe dry-run then mutation

- GIVEN an authorized user connects an external agent (such as Claude, Codex,
  T3 Code, Cursor, or a future autonomous agent) via Core's Remote MCP Server
  or `asym` CLI
- WHEN the agent searches available tools, previews a mutating operation with
  `--dry-run` (or dry-run tool parameter), and submits the mutation with an
  idempotency key
- THEN Core returns bounded structured JSON with exact before/after impact,
  executes idempotently without duplicating side effects on retry, and records
  both agent identity and delegating human owner in audit history

#### Scenario: A long-running agent workflow runs asynchronously without timing out

- GIVEN an authorized agent initiates a long-running operation (such as a
  reconciliation, import validation, or batch preview) through MCP or `asym`
- WHEN the operation exceeds synchronous response latency
- THEN Core returns a high-entropy, tenant- and principal-bound durable MCP
  Task / async job handle (and emits signed Phase 31 webhooks where subscribed)
- AND every subsequent status poll or cancellation re-proves current tenant and
  principal authorization before returning bounded structured state
