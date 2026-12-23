# eve-admin-mount-global-panel Specification

## Purpose

Define the compatibility, authentication, data-minimization, and authority
boundaries for exposing the isolated Eve runtime to Asym's platform operators,
and keep the Eve panel out of every tenant surface (ADR-0241).

## Requirements

### Requirement: The Admin Mount Uses The Eve Next.js Integration Only After Compatibility Is Proven

The admin mount MUST use Eve's Next.js integration **only after compatibility with the repo's installed Next.js version is proven**; otherwise the mount MUST be **explicitly blocked**.

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-cb4c52e75e5988388e1f` MUST apply without exception.

#### Scenario: Compatibility is proven against the installed Next.js version

- GIVEN the repo has `next` 16.3.3 installed
- WHEN the admin mount is considered for enablement
- THEN it is enabled only after compatibility with 16.3.3 is proven
- AND a newer-Next.js requirement is handled as a separate prerequisite, not bundled into this mount

#### Scenario: The Eve runtime stays a Node-isolated workspace package

- GIVEN Eve has distinct Node and dependency needs
- WHEN the admin mount is prepared
- THEN Eve runs as a dedicated workspace package with its Node needs isolated before mounting
- AND the repo's broader Node baseline is not changed by this mount

### Requirement: No Eve Panel Appears On A Tenant Surface

A tenant surface MUST NOT show an Eve panel, navigation entry, or tile to any tenant role. A global Eve panel,
when one is offered, MUST be offered only on Asym's internal operations host to a verified platform operator
with a second factor.
[VERIFIED-REPO: docs/adr/0241-eve-is-strictly-internal-platform-operator-engineering-bot.md:20]
[VERIFIED-REPO: docs/adr/0241-eve-is-strictly-internal-platform-operator-engineering-bot.md:21]

#### Scenario: A tenant administrator finds no Eve panel

- GIVEN a tenant administrator is in Mission Control, Web Studio, the donor portal, or the missionary workspace
- WHEN any page and its navigation are shown
- THEN no Eve panel, navigation entry, or tile is shown

#### Scenario: A panel is offered to a platform operator only

- GIVEN a global Eve panel is offered on Asym's internal operations host
- WHEN a person who is not a verified platform operator with a second factor opens a page there
- THEN the panel is not available to that person

### Requirement: The Global Panel Receives Basic Page Context Only

The global panel MUST receive **basic page context only**: **route, page identity, selected tenant or org, and safe UI state**.

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-fd78c9cff2fd9484af9e` MUST apply without exception.

#### Scenario: The panel is fed route, page identity, tenant, and safe UI state

- GIVEN the global panel is open on an admin page
- WHEN the page context is passed to the panel
- THEN it receives route, page identity, selected tenant or org, and safe UI state only
- AND it does not automatically receive table rows, donor details, payment data, raw form values, or sensitive records

### Requirement: The Mount And Panel Never Silently Send Raw Or Sensitive Data

The mount and panel MUST NOT **silently send** raw records, payment data, donor details, table rows, or sensitive form values.

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-b19ba66a9fa6420d69f5` MUST apply without exception.

#### Scenario: Sensitive data is never sent silently

- GIVEN an admin page contains donor details, payment data, table rows, or sensitive form values
- WHEN the global panel receives page context
- THEN none of that raw or sensitive data is sent silently to the panel
- AND only route, page identity, selected tenant or org, and safe UI state cross the boundary

#### Scenario: Panel tests assert the boundary in both directions

- GIVEN the global panel test suite runs
- WHEN it exercises the page-context feed
- THEN it verifies basic page context is included
- AND it verifies raw records, payment data, donor details, table rows, and sensitive form values are not silently included

### Requirement: The Mount Is Gated By Verified Session Auth And Enforces Session Ownership

The admin mount MUST derive tenant and user from verified session context and enforce ownership for session creation, continuation, and streaming.

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-71d44b642db415dcede4` MUST apply without exception.

#### Scenario: Tenant and user come from verified session context

- GIVEN a request reaches Eve through the admin mount
- WHEN the mount resolves tenant and user
- THEN it derives them from verified session context only
- AND it never accepts tenant or user IDs from prompts, model output, or tool input

#### Scenario: Session access enforces ownership

- GIVEN a user attempts to create, continue, or stream an Eve session through the mount
- WHEN the mount authorizes the access
- THEN it enforces ownership per the #426 auth boundary
- AND a user cannot access another tenant's or user's durable session

### Requirement: The Mount Exposes The #427 Shell On The #425 Runtime Without Redefining Them

The mount MUST **expose the #427 operations-first workspace shell** and **run on the #425 standalone Eve runtime**; it renders and hosts them and MUST NOT **redefine** the shell's panel set, decision-summary rule, or role-gating (#427), nor the runtime's workspace-package or model-policy integration (#425).

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-92ecf796620699d47902` MUST apply without exception.

#### Scenario: The mount hosts the shell and runtime it depends on

- GIVEN the admin mount is enabled behind the #426 auth gate
- WHEN a verified platform operator opens the Eve workspace
- THEN it exposes the #427 operations-first shell running on the #425 standalone runtime
- AND it does not redefine the shell's panels, decision-summary rule, role-gating, or the runtime's contract

### Requirement: The Mount And Panel Grant No New Authority

The live mount and global panel MUST remain a **HITL** surface, and the **release switch MUST stay off until verified**.

Every clause in `openspec/contracts/eve-admin-mount-global-panel.md#contract-6163c5f117bac5745c70` MUST apply without exception.

#### Scenario: The mounted panel stays HITL with the release switch off

- GIVEN this change is under review
- WHEN a reviewer inspects what it introduces
- THEN it adds no live tools, provider credentials, production data fetchers, or Supabase schema
- AND it remains a HITL surface with the release switch off until governance, auth, audit, evals, protected-area policy, kill switches, and rollback paths are verified

#### Scenario: The mount does not override higher-authority constraints

- GIVEN the mount and panel are defined and every kill switch is cleared
- WHEN Eve evaluates an action that touches a protected area or requires approval
- THEN the #417 protected-area and approval rules, #418 emergency-off precedence, and #426 auth gate still apply and can block it
- AND the mount never widens Eve's authority
