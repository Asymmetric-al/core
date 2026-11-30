# Delta for Platform Surfaces

## MODIFIED Requirements

### Requirement: Mission Control As The Staff Operations Surface

Mission Control SHALL be the main staff operations console and the most heavily used daily surface in the platform. It MUST show one curated set of at most six active organization-level funds on Reports, Home, and first in `Mod+K`, with no enforced minimum; closing a pinned fund MUST remove its pin atomically without auto-pinning another.

Every clause in `openspec/contracts/platform-surfaces.md#contract-15a417f5fe028fd996be` MUST apply without exception.

#### Scenario: A new capability carries operational depth

- GIVEN a feature includes staff controls, organization-wide visibility,
  exception handling, reporting impact, or administrative setup
- WHEN an agent decides where that feature belongs first
- THEN Mission Control is the primary surface unless product truth is
  explicitly changed in OpenSpec
- AND other surfaces may expose role-appropriate slices without becoming the
  conceptual home of that depth

#### Scenario: Leadership and staff reach curated organization-level funds without sidebar clutter

- GIVEN an organization has pinned a curated set of one to six active organization-level funds
- WHEN authorized staff with `admin.reports.view` open Reports, Home, or `Mod+K` search
- THEN Reports displays the Organization funds strip above charts and the fund grid with an All / Organization funds filter
- AND Home displays a compact Organization funds shortcut strip beside QuickActionsRow linking to Reports and filtered contributions
- AND `Mod+K` offers the same curated funds first, then lets staff search all active organization-level funds by name or "general fund"
- AND the global left sidebar contains no individual fund entries

#### Scenario: A seventh pin is refused

- GIVEN the organization already has six pinned active organization-level funds
- WHEN an authorized administrator tries to pin another
- THEN the governed command refuses the seventh pin and keeps the existing six in order

#### Scenario: Fewer than four funds or zero funds are pinned

- GIVEN an organization has five active organization-level funds
- WHEN an authorized administrator saves two pins, or removes all pins so zero remain
- THEN the governed command accepts both sets with no enforced minimum
- AND when zero funds are pinned, Reports omits the strip and shows its charts, `FundsGrid`, and the All / Organization funds filter, Home omits the strip beside `QuickActionsRow`, and `Mod+K` omits the curated strip while still searching all active organization-level funds

#### Scenario: A pinned fund is closed

- GIVEN an organization has five active organization-level funds with four pinned in a chosen order
- WHEN an authorized administrator closes one of the pinned funds with a non-blank reason
- THEN the governed close command closes the fund and removes its pin atomically in the same audit row
- AND the remaining three pinned funds keep their relative order with no fund re-pinned automatically
- AND Reports, Home, and `Mod+K` show those remaining three pinned funds in order

#### Scenario: Organization-level fund cards remain accessible on keyboard and narrow screens

- GIVEN staff view organization-level fund cards on Reports or Home via keyboard or on a narrow mobile viewport
- WHEN they navigate the cards and their actions
- THEN each card shows fund name, Legal Entity badge when multi-entity, status and visibility, Period net giving (never Available balance), gift and donor counts, last gift date, View gifts, and allowed Copy link or Manage actions
- AND all controls are native focusable elements with accessible names and no nested interactive controls, reachable via `Mod+K` or mobile Search
- AND cards stack single-column with tabular numerals, wrapped multi-line names, and no horizontal scroll

#### Scenario: A missionary opens the missionary workspace

- GIVEN a signed-in user holds a missionary membership and opens the missionary workspace
- WHEN the workspace renders its support, gift, and settings views
- THEN no organization-level fund totals, donors, shortcuts, or administration controls appear in the missionary workspace

### Requirement: Public Tenant Website As The Public Ministry Surface

The public tenant website SHALL be the public face of the ministry. Its public giving choice surface MUST show active listed organization-level funds in a separate section with Fund ID links; template giving buttons MUST lead to that choice list; Web Studio single-fund bindings use the Fund ID (ADR-0124) and hide Give when closed or hidden.

Every clause in `openspec/contracts/platform-surfaces.md#contract-6c69f76e2259695be6c0` MUST apply without exception.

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

#### Scenario: A visitor discovers active listed organization-level funds on the public choice list

- GIVEN a tenant has active organization-level funds marked `listed`
- WHEN a visitor opens the public giving choice surface or follows a template giving button
- THEN the template giving button leads to the public choice list where active `listed` organization-level funds appear prominently in a distinct "Support our ministry" section
- AND each entry displays only the tenant-chosen name, optional public-classified note, and explicit `/checkout?fund_id=<UUID>` link

#### Scenario: All organization-level funds are hidden or closed

- GIVEN every organization-level fund for a tenant is `hidden` or closed (`is_active = false`)
- WHEN a visitor opens the public giving choice surface or follows a template giving button
- THEN the "Support our ministry" section is omitted cleanly while template buttons still lead to the public choice list
- AND direct checkout links to hidden or closed funds fail closed while any active `direct_link_only` fund still accepts its exact Fund ID

#### Scenario: A Web Studio page binds one organization-level fund by Fund ID

- GIVEN staff with `web_studio.publish` bind a public page or single-fund button in Web Studio to an active organization-level fund's Fund ID
- WHEN the fund is active and not hidden, and then later closed or set to `hidden`
- THEN the published page links explicitly to that Fund ID while eligible under ADR-0124 and ADR-0237
- AND once the fund is closed or hidden, the page remains public, its Give action hides fail-closed with no fallback to another fund, and Web Studio reports the unavailable binding to authorized staff
