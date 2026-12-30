## ADDED Requirements

### Requirement: Phase25 Exact Donor Context And Native Authentication Qualification

Donor-facing access SHALL use the existing current Tenant Authorization Context and validated assignment; exact record grants narrow, never replace, that context. Personal, represented, reader, credential and document subjects remain distinct. Native social linking SHALL remain unactivated until the supported direct-endpoint possession guarantee is established; a Core callback or hidden button is insufficient.

#### Scenario: Exact task return

- **WHEN** a qualified represented or record-specific task crosses authentication
- **THEN** the same current permitted task/subject is restored without fabricated donor records or broader list rights

#### Scenario: Native linking not qualified

- **WHEN** the selected native social profile lacks the required supported pre-link guarantee
- **THEN** affected activation remains blocked; no experimental isolation, broker/fork or provider removal is silently substituted

#### Scenario: Personal contact update

- **WHEN** a donor changes a permitted ordinary contact field
- **THEN** the exact owner atomically records the current personal change and audit without mutating Auth, legal/public/billing/represented identity

### Requirement: One Donor Account Address Per Organization

Where a donor account zone is configured, each organization's donor account SHALL be served at its own address on a name Core controls. The address SHALL select the organization and SHALL NOT authorize. Donor access there MUST require a live donor membership in that organization, read on the server for the request.

#### Scenario: A donor of two organizations opens one account

- **GIVEN** a person with live donor memberships in two organizations
- **WHEN** the person opens the address of the first organization while signed in there
- **THEN** the donor account of the first organization opens and names nothing of the second
- **AND** the address of the second organization is still signed out in that browser

#### Scenario: An address without a donor account for the person

- **WHEN** a signed-in person without a donor membership in the address's organization opens it
- **THEN** access is refused with the same page whether or not the person gives to another organization

#### Scenario: An unknown address

- **WHEN** a request arrives at a name under the zone that belongs to no organization, or to a closed one
- **THEN** it is answered as a page that does not exist, and never by the shared address

#### Scenario: A gift to another organization

- **WHEN** a checkout, a monthly gift or a restart at one organization's address names a fund, a worker or a gift of another organization
- **THEN** it is refused exactly as an unknown one is

#### Scenario: Mail from an organization's address

- **GIVEN** a person with live donor memberships in two organizations
- **WHEN** the person asks for a recovery link at the address of one of them
- **THEN** that organization alone sends it, and the link opens at its own address
- **AND** the page answers the same for an address that no organization knows

#### Scenario: A person does not know the address of an account

- **WHEN** a person asks at the shared address for the address of their account
- **THEN** the page answers the same for every email address, before Core reads anything about it
- **AND** each organization where that email address has a live donor account mails its own address from its own sender, and names no other organization

#### Scenario: An earlier address of an organization

- **WHEN** a page is opened at an address the organization had before
- **THEN** the visitor is led to the same page at its current address, and never to another organization's

#### Scenario: No zone is configured

- **WHEN** the environment has no donor account zone
- **THEN** every address in use answers as it did before this requirement
- **AND** a name two or more labels below a Core name, unless the environment's own settings name it, is answered in the donor app as temporarily unavailable, and never by the shared address

### Requirement: No Choice Between Organizations In The Donor Account

No page, message or answer at one organization's donor account address SHALL depend on whether the person has a relationship with another organization. The donor account SHALL NOT offer a list, a chooser or a switch of organizations.

#### Scenario: The shared address

- **WHEN** a signed-in person who cannot use the shared donor address opens it while a zone is configured
- **THEN** the page says the same words whether the person has no donor account or several

### Requirement: Phase25 Guest-Origin Newsletter Recipient Access

Before the Q25 consumer is dispatched, P28 and P12 SHALL implement and qualify the already-ratified narrow guest-origin recipient-access extension.

Every clause in `openspec/contracts/identity-and-access.md#contract-3c4485064f0a1589d8fe` MUST apply without exception.

#### Scenario: Intended recipient reads a guest-origin request

- **GIVEN** a qualified P23 request is addressed to its frozen intended human and its detail remains available
- **WHEN** that human opens it through a currently authorized P28/P12 context
- **THEN** the admitted source detail is available without inventing a financial or supporter relationship for the visitor
- **AND** the displayed request and body-access deadline retain their original source meaning

#### Scenario: An unrelated or newly assigned person attempts access

- **WHEN** a new assignee, spouse, Page editor, generic missionary role, same-email account or revoked context attempts the request through any exposed path
- **THEN** access is denied unless that exact frozen recipient and current source-purpose authority independently admit it
- **AND** expired or withdrawn detail is not restored by reassignment, authentication, local engagement or replay
