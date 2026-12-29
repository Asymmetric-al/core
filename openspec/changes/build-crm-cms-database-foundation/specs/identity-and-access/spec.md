# Delta for Identity And Access

## ADDED Requirements

### Requirement: The Database Enforces The Tenant Boundary For Every Caller With A User Identity

The database MUST enforce the tenant boundary, independently of application checks, for every caller that carries a user identity.

Every clause in `openspec/contracts/identity-and-access.md#contract-fff227477a6c468c23d4` MUST apply without exception.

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

#### Scenario: An agent works while its owner is not signed in

- **GIVEN** an agent outside the app holds a credential that has not ended, and the one assignment it names is live in an active tenant
- **WHEN** Core's server passes the credential's digest to an agent entry whose right the credential, the agent and the owner all hold
- **THEN** the work is done in the tenant of the stored credential
- **AND** the audit row names the agent, the credential and the owner

#### Scenario: An agent's owner lost the assignment

- **GIVEN** the assignment an agent names was revoked, or the tenant was suspended, after the credential was given
- **WHEN** the agent sends its next request
- **THEN** the entry refuses and writes no change
- **AND** another live assignment of the same person does not stand in

#### Scenario: An operator under a support grant tries to write

- **GIVEN** an operator holds a live support grant in tenant A and selects it
- **WHEN** they read a staff-wide table and then attempt an insert or a governed command in tenant A
- **THEN** the read is admitted and the write and the command are refused

#### Scenario: Payload's runtime reaches outside `cms`

- **GIVEN** the Payload runtime connects as its confined runtime role
- **WHEN** it attempts to read `public.donors` or to create a table
- **THEN** the database refuses both
- **AND** row isolation between tenants inside `cms` remains the responsibility of Payload's access functions, tested with two tenants

### Requirement: An Imported Donor Claims Their Record Only After An Administrator Confirmed The Import's Addresses

A donor with an eligible imported record MUST be able to claim it by proving control of the imported mailbox with a one-time link while an administrator's confirmation of the import's addresses is in force. Without that confirmation, or if the address or record fails the claim rules, the system MUST refuse the claim. Confirmation alone MUST NOT link a login.

#### Scenario: An imported donor claims their record

- **GIVEN** an administrator confirmed the addresses of a committed import and the donor's record and address qualify for a claim
- **WHEN** a person signed in with a donor's imported address asks for their giving history and opens the link sent to that address
- **THEN** their login is linked to the imported record and they see its gifts, marked as recorded outside Asym
- **AND** no message left Core before they asked

#### Scenario: Nobody confirmed the import

- **WHEN** a person asks for the record of an import whose addresses nobody confirmed
- **THEN** no link is made and the record stays unlinked
- **AND** the answer is the same as for a confirmed import and for an address nobody holds

#### Scenario: The confirmation is withdrawn while a link is open

- **GIVEN** a donor of a confirmed import holds an unused link
- **WHEN** an administrator withdraws the confirmation, or starts to reverse the import, and the donor then opens the link
- **THEN** the link is refused and nothing is linked
- **AND** a claim that finished before stays as it is
- **AND** an unused link of a donor from another confirmed import still works

### Requirement: The Link That Finishes A New Donor Account Also Adds The Giving History

New registration messages and their pages MUST name the organization and both purposes, finishing the account and adding eligible giving history. They MUST NOT say whether a record exists. A one-time registration link whose message named both purposes MUST also claim any eligible donor record under the same rules as a separate claim link, without a second message. An older link whose message named the account alone MUST finish only the account. Its page MUST NOT offer or imply a claim.

#### Scenario: The person who confirms the address decides what the account holds

- **GIVEN** an earlier sign-up for the address was never finished
- **WHEN** the person who received the link finishes the account
- **THEN** no password and no name from the earlier sign-up remains

#### Scenario: Auth confirms the address before the session can be kept

- **GIVEN** a donor submitted the password form on the original live landing
- **AND** Auth confirmed the new login during its reservation but the session could not be stored
- **WHEN** the donor sends the form again, even if the previous response never arrived
- **THEN** the same landing can finish the still-passwordless login without a second email
- **AND** no password is saved until the verified session is kept
- **AND** the claim runs only for the original eligible record and cannot link it twice

#### Scenario: A new donor finishes their account

- **GIVEN** a donor without a login whose record can be claimed with their address and a registration message naming both purposes
- **WHEN** they open the registration link and choose a password
- **THEN** their account is finished and linked to that record
- **AND** they received one message

#### Scenario: No record can be claimed

- **WHEN** a person finishes their account and no record can be claimed with their address
- **THEN** the account is finished with the same answer and nothing is linked
- **AND** a person who came from a gift returns to it

#### Scenario: The message named the account alone

- **GIVEN** a registration link sent before its message named the giving history
- **WHEN** the person finishes their account with it
- **THEN** the page names the account alone, the account is finished and nothing is linked
- **AND** they can still ask for a claim link

#### Scenario: Two submissions overlap

- **GIVEN** one submission is finishing a login
- **WHEN** a second one for the same login arrives, from the registration or from an invitation
- **THEN** it is asked to try again and uses nothing
- **AND** the password chosen in the first one signs in

#### Scenario: The step stopped after the link was opened

- **GIVEN** the password was saved and the step stopped before the claim
- **WHEN** the person tries again on the same page with the password they chose
- **THEN** the step finishes and the record is linked if it still qualifies

#### Scenario: Registration stops after saving the password

- **GIVEN** the provider accepted the password and either refused to end the other sessions or the claim and confirmation services were both unavailable
- **WHEN** the person submits a different password on the returned form
- **THEN** the password stays unchanged, the browser receives no session, no record is linked and the form remains available
- **AND** the original password can finish the registration on that page once the services recover, with one use of the link and no second email

#### Scenario: The password service’s reply is lost

- **GIVEN** a registration or new invitation is waiting on a password save whose outcome is unknown
- **WHEN** the reservation expires and the person submits the form again
- **THEN** a password that was saved must be verified and cannot be replaced on that page
- **AND** if no password was saved, the person can still choose one even after unrelated changes to the login

### Requirement: An Administrator Confirms The Addresses Of A Whole Import

A tenant administrator who holds the import capability MUST confirm the addresses of a whole import with a reason, and the database MUST audit it and read it when a claim is asked for, when its link is made and when the link is used. It MUST NOT link a login, send a message or change a donor's record, and it MUST NOT count for an address that is not one person's or that changed after the import.

#### Scenario: Someone who may not confirm tries to

- **WHEN** a person without the import capability, an administrator of another organization, or a support grant sends the confirmation
- **THEN** the database refuses it and writes neither a confirmation nor an audit row

#### Scenario: The address is not one person's

- **GIVEN** the addresses of an import are confirmed
- **WHEN** a request names a shared mailbox such as an office address, an address that another person of the organization also uses, an organization's record, an archived person, or an address that changed after the import
- **THEN** no link is made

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

### Requirement: Typed Work Survives An Expired Session For The Same Person Only

When a session ends by its Core time limit, or the sign-in service ends one whose login never was staff, a page of Mission Control, Web Studio, the missionary workspace or the donor portal that holds unsaved typing MUST cover its content and keep the typing. It MUST show it again only after the server confirms that the person now signed in still holds the page's live assignment. A change that met the end, or still waited then, MUST NOT be sent by itself after the return.

#### Scenario: The same person signs in again

- **GIVEN** a person has typed half a note when their session expires
- **WHEN** they sign in again in another tab
- **THEN** the page shows the note as they left it, with the cursor where it was
- **AND** saving it once records it once

#### Scenario: A login that never was staff

- **GIVEN** a donor or a missionary whose login never had a staff membership, and so has no Core time limit, has typed half a message
- **WHEN** the sign-in service answers that their session was revoked, while the session's token is still valid
- **THEN** the page is covered and keeps the typing, as a staff page is when it expires
- **AND** it shows the typing again after the same person signs in again

#### Scenario: The sign-in service gives no answer

- **GIVEN** a page holds unsaved typing
- **WHEN** the connection drops, or the sign-in service fails, is too busy or limits requests
- **THEN** the page is not covered
- **AND** a page that is already covered stays covered

#### Scenario: Another person signs in at the same browser

- **GIVEN** a page is covered with one person's unsaved typing
- **WHEN** another person signs in
- **THEN** the page never shows the typing to them
- **AND** the typing is gone from the page

#### Scenario: An automatic save met the expiry

- **GIVEN** a page's automatic save was refused, or got no answer, because the session ended
- **WHEN** the same person signs in again
- **THEN** the page keeps what they typed
- **AND** sends none of it until they edit or save it

#### Scenario: A Web Studio save waited for its next try

- **GIVEN** an automatic save of a page failed, and more text was typed while it waited for its next try
- **WHEN** the session ends and the same person signs in again
- **THEN** the editor shows the text and says that it is not saved
- **AND** sends none of it until they save it
- **AND** asks before the page is left

#### Scenario: A change was waiting its turn when the session ended

- **GIVEN** a person pressed Publish while an earlier save of the same post was still under way
- **WHEN** the session ends before that save is answered and the same person signs in again
- **THEN** the post is not published
- **AND** the page says that the last change may not have been saved

### Requirement: A Revoked Staff Session Keeps Nothing On The Page

When the sign-in service says that a session is gone, the typing MUST be kept only if the database confirms, for that session's own token while it is still valid, that the login never had a staff membership. In every other case the page MUST be removed with what was typed on it. The browser MUST NOT be able to change this answer.

#### Scenario: A staff session is revoked

- **GIVEN** a staff member has typed half a note
- **WHEN** their session is revoked, or the sign-in service refuses to renew it
- **THEN** the page is removed and the typing with it
- **AND** the typing does not come back when the same person signs in again

#### Scenario: A login that is staff and missionary

- **GIVEN** a login that has a staff membership holds unsaved typing in the missionary workspace or the donor portal
- **WHEN** its session is revoked
- **THEN** the page is removed, as in Mission Control

#### Scenario: Staff access was taken away together with the session

- **GIVEN** a person's staff membership ends, or their organization is suspended
- **WHEN** their session is revoked at the same time
- **THEN** the page is removed

#### Scenario: Nothing proves whose session it was

- **GIVEN** a page holds unsaved typing and the sign-in service says that its session is gone
- **WHEN** the session's token has run out, or the database gives no answer
- **THEN** the page is removed, for a donor and a missionary as well

### Requirement: A Covered Page Takes No Input

While a page is covered, no key, press, focus change, paste or drop MUST reach anything outside the cover, and focus MUST stay in the cover or return to it. The cover's own controls MUST keep working by pointer, by keyboard and with a screen reader.

#### Scenario: A press beside the cover, then Escape

- **GIVEN** a page is covered while a dialog on it holds unsaved typing
- **WHEN** the person presses beside the cover and then presses Escape
- **THEN** the cover and the dialog under it both stay open
- **AND** the typing is there when the same person signs in again

#### Scenario: Back while a page is covered

- **GIVEN** a page is covered and the person reached it from another page of the same app
- **WHEN** the person presses the browser's Back button
- **THEN** the covered page keeps its address and its typing, and the earlier page is not shown under the cover

### Requirement: A Save That Met The Expiry Is Told

When a change was refused or left unconfirmed because the session ended, the cover MUST say that it may not have been saved, and the page MUST say so again after the same person returns. Both MUST be announced to screen readers. The page MUST NOT say it when no change was refused or left unconfirmed.

#### Scenario: Save is pressed after the session has expired

- **GIVEN** a person's session has expired while they typed a note
- **WHEN** they press Save
- **THEN** the cover says that the last change may not have been saved
- **AND** the page says so again after they sign in again
- **AND** nothing is saved until they press Save again

### Requirement: Kept Typing Is Discarded And Never Stored

Typing kept behind a cover MUST be discarded when another person signs in, when a person signs out in any tab, when the person chooses to discard it, and after 12 hours. It MUST NOT be written to browser storage, a cookie, an address or a log.

#### Scenario: A person signs out in another tab

- **GIVEN** a page holds unsaved typing
- **WHEN** the person signs out in another tab
- **THEN** the page is wiped at once
- **AND** it is wiped even when a request that was under way is told, after the sign-out, that the session expired

### Requirement: Sign-In Says Why The Session Ended

The sign-in page MUST say whether the session expired or the person signed out, and MUST ignore any other reason.

#### Scenario: A session expired

- **GIVEN** a person's session has expired
- **WHEN** they open a page that needs a session
- **THEN** the sign-in page says that the session expired
- **AND** signing in returns them to the page they asked for

#### Scenario: A person signs out

- **GIVEN** a person is signed in
- **WHEN** they press Sign out and it succeeds
- **THEN** the sign-in page they land on says that they signed out
- **AND** that page opens once, after the server has answered, also when the page has already noticed that its session ended
- **AND** when it fails, they stay where they are and are told that it failed

#### Scenario: A request was already let in when the session expired

- **GIVEN** a person's session expires after the server let a request of their page in and before the request is decided
- **WHEN** the request is refused because the session has ended
- **THEN** the page is covered and keeps the typing, as after any other request that met the expiry
- **AND** a request refused for another reason, such as a removed membership, another organization or another person, wipes the page

#### Scenario: An answer about an ended session arrives after the next sign-in

- **GIVEN** a person's session has expired and they have signed in again
- **WHEN** the answer to a session check of the expired session, or to an API request that was refused because it had expired, arrives late
- **THEN** the new session goes on unchanged
