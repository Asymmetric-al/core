# Delta for Platform Surfaces

## MODIFIED Requirements

### Requirement: Donor Portal As The Donor Self-Service Surface

The donor/supporter portal (`apps/donor`) SHALL be the unified self-service home for all non-staff, non-appointed-missionary people (`ADR-0242`, `ADR-0243`, `ADR-0245`).

Every clause in `openspec/contracts/platform-surfaces.md#contract-bcac29727b93aed47a3c` MUST apply without exception.

#### Scenario: A donor wants to complete a common giving task

- GIVEN a donor wants to update a recurring gift, change a payment method, find
  a receipt, or review giving history
- WHEN an agent designs or changes the donor portal flow
- THEN the action is surfaced clearly in donor language and completed without
  staff-style setup, review queues, or operational clutter
- AND the portal remains focused on donor self-service rather than internal
  administration

#### Scenario: Donor sign-in and the donor account stay on Core-controlled names

- GIVEN a Tenant operates a verified public website on `ministry.org`
- WHEN a donor follows the website's sign-in link, recovers a password, or opens
  their giving history or signed-in checkout
- THEN sign-in, callbacks, session cookies, signed-in or repeat-gift checkout,
  and the donor account are served only on a name Core controls
- AND any return address back to `ministry.org` targets only a public page on
  one of the Tenant's own active names so the hand-off cannot be used as an open
  redirect
- AND every login page, callback, session-cookie-setting route, signed-in page,
  and public-page session-cookie refresh requested on `ministry.org` is refused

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
- THEN a name Core controls and the Tenant Donor Account Brand present the
  donor's authorized history across both Sites, with any return link targeting a
  public page checked against that Tenant's own active names
- AND neither entry Site serves a sign-in form, callback, session cookie, or
  session-cookie refresh, nor creates a separate account or reskins the account
  shell
