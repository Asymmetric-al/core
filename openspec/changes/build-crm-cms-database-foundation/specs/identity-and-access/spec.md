# Delta for Identity And Access

## ADDED Requirements

### Requirement: The Database Enforces The Tenant Boundary For Every Caller With A User Identity

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

Every clause in `openspec/contracts/identity-and-access.md#contract-c33aa773f794ff6080a6` MUST apply without exception.

#### Scenario: A server handler reads on the caller's token

- **GIVEN** a person holds a live staff membership in tenant A and none in tenant B
- **WHEN** a server handler reads a tenant table on that person's token with tenant B named as the active tenant
- **THEN** the database returns no row of tenant B
- **AND** the handler used the caller-token client, not the service key

#### Scenario: A person in two tenants names no tenant

- **GIVEN** a person holds live memberships in tenants A and B
- **WHEN** a read on that person's token names no active tenant
- **THEN** the database returns no row of either tenant

#### Scenario: A staff member calls a governed command directly

- **GIVEN** a staff member whose selected assignment lacks `contributions.run_refunds`
- **WHEN** they call the refund command through the Data API with a valid gift ID
- **THEN** the command refuses inside the database
- **AND** no refund, reservation, outbox or audit row is written

#### Scenario: A signed-in user calls a worker command

- **WHEN** a signed-in or anonymous caller invokes a worker command or publish fulfilment
- **THEN** the call is refused because only the service key may execute it
- **AND** no row changes

#### Scenario: An operator under a support grant tries to write

- **GIVEN** an operator holds a live support grant in tenant A and selects it
- **WHEN** they read a staff-wide table and then attempt an insert or a governed command in tenant A
- **THEN** the read is admitted and the write and the command are refused

#### Scenario: Payload's runtime reaches outside `cms`

- **GIVEN** the Payload runtime connects as its confined runtime role
- **WHEN** it attempts to read `public.donors` or to create a table
- **THEN** the database refuses both
- **AND** row isolation between tenants inside `cms` remains the responsibility of Payload's access functions, tested with two tenants

### Requirement: An Open Page Ends With The Assignment It Was Rendered For

An open page of Mission Control, the missionary workspace or Web Studio MUST stop showing its content within 3 seconds, while it is visible and the server answers within half a second, of the end of the assignment it was rendered for, or of its person's loss of the tenant administrator flag.

The server MUST decide whether an assignment is live. A failed read, an unreachable server or an expired staff session MUST NOT be treated as an ended assignment, and asking MUST NOT count as staff activity.

#### Scenario: A role changes while a record is on screen

- **GIVEN** a person has a private care note open under their member care assignment
- **WHEN** an administrator moves them to another role
- **THEN** the note leaves the screen within 3 seconds with nobody at the page
- **AND** the page's cached records are removed from the browser's memory

#### Scenario: An answer arrives after the role ended

- **GIVEN** a page asked for a record while its assignment was live
- **WHEN** the assignment ends and the whole answer has arrived only after the page ended, or more than 2 seconds after it was asked for
- **THEN** the page does not show the record

#### Scenario: A person holds a role in two organizations

- **GIVEN** a person has one page open in each of tenants A and B
- **WHEN** their membership in tenant A is revoked
- **THEN** the page in tenant A stops showing its content
- **AND** the page in tenant B keeps working

#### Scenario: The browser returns to a page it kept

- **GIVEN** the browser kept a page in memory when its person left it
- **WHEN** the person returns to it with Back
- **THEN** its content is shown only after the server confirms that the assignment is live

#### Scenario: The server cannot say

- **WHEN** an open page cannot learn whether its assignment is live
- **THEN** the page stays open
- **AND** an answer whose last part arrived more than 2 seconds after it was asked for is not shown until the assignment is confirmed
