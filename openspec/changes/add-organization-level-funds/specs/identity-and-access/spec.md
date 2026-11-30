# Delta for Identity And Access

## ADDED Requirements

### Requirement: Organization-Level Fund Access Enforces Caller-Token Reads, Operator Grant Limits, And Tenant Isolation

Staff reads of organization-level funds and totals MUST run on the caller's token under tenant-scoped RLS, never a service-role cache. Public and donor views MUST use host-resolved projections exposing only public-classified display fields, never internal or care columns. Platform operators MAY run tenant provisioning. They MUST have an active support grant to read funds and MUST NOT manage funds through that grant; missionaries and other organizations MUST have zero access.

#### Scenario: Home and Reports read organization-level fund totals on the caller's token

- GIVEN a signed-in staff member with `admin.reports.view` loads Home, Reports, or `Mod+K` search
- WHEN the server reads organization-level funds and effective-amount totals
- THEN the query runs on the caller's token under tenant-scoped RLS rather than a service-role cached reader
- AND only the caller's active tenant's non-reserved funds are returned, with aggregate totals containing no donor PII

#### Scenario: Public and donor projections expose only public-classified display fields

- GIVEN `public.funds` retains Mission Control field policies and an internal `care`-classified description column
- WHEN a public giving choice list or checkout configuration resolves an eligible organization-level fund for a verified host
- THEN the host-resolved projection returns only explicitly public-classified safe display fields (display name, optional dedicated public note, and target reference)
- AND internal columns, staff notes, visibility flags, restriction metadata, and `fee_cover` funds are never exposed

#### Scenario: Platform operator provisions a tenant or reads under an expiring support grant

- GIVEN a platform operator on `authz.platform_operators` with MFA
- WHEN they run tenant provisioning, read organization-level funds under an active unexpired WP10 support grant, or attempt a tenant fund write or ungranted read
- THEN provisioning follows "Organization-Level Funds Are Ordinary Funds With Explicit Visibility And Restriction Class" in the donation-lifecycle delta
- AND the active support grant admits read-only views of organization-level funds while any ungranted read and any fund edit, hide, pin, or close command is refused

#### Scenario: A missionary or a person of another organization attempts access

- GIVEN a missionary of the same organization or any user of another organization
- WHEN they attempt to read `public.funds`, call Mission Control fund endpoints, submit a cross-tenant Fund ID at checkout, bind another tenant's fund in Web Studio, or invoke a governed fund command
- THEN RLS, same-tenant foreign keys, host-verified functions, capability checks, and field policies refuse every path with zero cross-tenant or missionary leakage

## MODIFIED Requirements

### Requirement: Sensitive Actions Enforce Capabilities Server-Side

Sensitive and high-risk actions MUST resolve fine-grained capabilities server-side from the actor's role, staff subrole, and tenant memberships, and MUST deny on mismatch; UI hiding MUST NOT be treated as sufficient protection. Organization-level fund management MUST require `contributions.manage_settings`, held today only by `tenant_admin`.

Every clause in `openspec/contracts/identity-and-access.md#contract-d5b1944180548d20688d` MUST apply without exception.

#### Scenario: Non-finance staff attempts a refund

- GIVEN a staff user whose resolved capabilities do not include the refund
  capability
- WHEN they attempt a refund action
- THEN the server denies it with an authorization error
- AND UI hiding is not treated as the protection

#### Scenario: A non-admin attempts to manage automations

- GIVEN a user without the automation management permission
- WHEN they attempt to create, edit, or activate an automation
- THEN the server rejects the action before any change is made

#### Scenario: Finance staff without contributions.manage_settings attempts to manage an organization-level fund

- GIVEN a `staff:finance` member whose resolved capabilities exclude `contributions.manage_settings`
- WHEN they attempt to create, edit, hide, list, pin, or close an organization-level fund via UI, API, or direct SQL command call
- THEN both the server boundary and the `tenant_guard` SQL command deny the action
- AND no new role or widened capability bundle is introduced

#### Scenario: Existing capabilities govern read, drill-down, correction, and page binding

- GIVEN staff members across existing sub-roles and `tenant_admin`
- WHEN they view aggregate fund cards, open filtered Contribution Hub gifts, apply gift reallocations, manage funds, or bind Web Studio pages
- THEN `admin.reports.view` admits aggregate cards across `listed`, `direct_link_only`, and `hidden` funds (excluding `fee_cover`) without donor PII
- AND `admin.gifts.manage` and `contributions.view_detail` govern Contribution Hub drill-down, `contributions.apply_corrections` governs reallocations, `web_studio.publish` governs Web Studio bindings, and `contributions.manage_settings` governs `/settings/funds` and fund lifecycle commands
