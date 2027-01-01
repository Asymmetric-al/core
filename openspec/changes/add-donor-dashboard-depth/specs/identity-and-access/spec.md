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

### Requirement: A Login Of Its Own For Each Donor Account

Where a donor account zone is configured, a new donor account SHALL get a login of its own for its organization and email address. Core SHALL keep the email address and SHALL give the auth server a generated address that receives no mail. The generated address MUST NOT be shown, mailed, logged or used as the person's address. A change to one organization's login SHALL leave the person's donor accounts at other organizations as they are.

#### Scenario: One mailbox with donor accounts at two organizations

- **GIVEN** a person whose donor accounts at two organizations have logins of their own
- **WHEN** the person sets a password, recovers the account, signs out other sessions or changes the email address at the first organization
- **THEN** the password, the sessions and the email address at the second organization are unchanged
- **AND** mail about the change comes from the first organization alone

#### Scenario: A login that several organizations share

- **GIVEN** a login that already has a donor account at the organization from before
- **WHEN** the person signs in there
- **THEN** that login keeps serving the account until the account is moved

#### Scenario: A colleague who also gives

- **WHEN** a person with a staff or missionary login opens a donor account at an organization with the same email address
- **THEN** the donor account gets a login of its own, and the staff or missionary login stays as it is

#### Scenario: Rules about a person who has several logins

- **GIVEN** a person whose staff login and donor login have or had the same confirmed email address, or were separated by a move
- **WHEN** Core decides whether to keep the person's name back, whether a public page may show it, whether they are staff in CRM, or whether a care case, claim or access is their own
- **THEN** it considers the records of all their logins, also after one of the email addresses changes
- **AND** neither login gains access to the other, and no answer says that they belong together

#### Scenario: An address goes to a new owner

- **GIVEN** a staff login left an email address that the person's donor account still uses
- **WHEN** somebody else gets a login with that address
- **THEN** Core treats the two as different people

#### Scenario: An operator moves an earlier donor account

- **GIVEN** a donor account whose login several organizations or a staff role share
- **WHEN** a platform operator moves that account to a login of its own
- **THEN** the donor's access moves to the new login, the other roles keep the earlier one, and the gifts and their authors stay as they are
- **AND** the operator can move the account back while the earlier login exists

#### Scenario: The email address of a login cannot be read

- **WHEN** Core cannot read the email address that belongs to a signed-in donor's login
- **THEN** the request fails, and the generated address is not used in its place

#### Scenario: An address that Core does not know

- **WHEN** a password is entered for an email address without a login at the organization
- **THEN** the auth server is asked all the same, and the answer is the one for a wrong password

#### Scenario: A donor login is deleted

- **WHEN** the login of a donor account is deleted at the auth server
- **THEN** Core no longer keeps the email address with it, and a later sign-in with that address starts a new login

### Requirement: Email-First Sign-In On A Donor Account Address

At an organization's donor account address, sign-in SHALL start with the email address alone. One mail from that organization SHALL carry one link and one code for the same issuance. No session, login or claim SHALL come from the request itself or from opening the link without pressing its button. The page MUST answer the same for every email address, before Core reads anything about it.

#### Scenario: What the mail says

- **WHEN** the organization sends the mail
- **THEN** it says that using the link or the code signs the person in, creates the account if there is none and adds any giving history the organization can match to the person by that address
- **AND** no text calls the mail a second factor

#### Scenario: A person with a donor account at the organization

- **WHEN** the person uses the link or the code
- **THEN** the person is signed in at that address and returns to the task they came for, or else opens the donor account
- **AND** with several requests open in one browser, that is the task of the request whose mail was used

#### Scenario: A person with a donor account at another organization only

- **WHEN** the person uses the link or the code
- **THEN** the person is signed in, and a giving record this organization holds for the address is added under the claim rules
- **AND** without such a record the page says that this organization has no giving history to show for the address, and names no other organization

#### Scenario: A donor whose record nobody has claimed

- **GIVEN** the organization holds one giving record that the claim rules admit for the address
- **WHEN** the person uses the link or the code
- **THEN** the account exists, the record is linked to it, and the donor account opens

#### Scenario: A claim mail opened again after signing in

- **GIVEN** a person asked for a mail that adds their giving history, and signing in by mail has linked the record since
- **WHEN** the person opens the earlier mail again and continues
- **THEN** the record stays linked once, and the page says that a record of the person's giving is already on the account and leads to it

#### Scenario: An earlier sign-up was not finished

- **GIVEN** a login for the address whose confirmation never reached the person or whose answer was lost
- **WHEN** the person asks for a new mail and uses it
- **THEN** the person is signed in, and a password chosen before the address was confirmed no longer works

#### Scenario: An address the organization does not know

- **WHEN** a person uses the link or the code sent to an address without a giving record
- **THEN** the person is signed in and the page says how to give and whom to ask
- **AND** a gift the person had started continues while guest giving is open, or when the organization has a giving record for the person

#### Scenario: Several or disputed records

- **WHEN** the claim rules do not admit one single record for the address
- **THEN** no record is opened, the outcome is kept for staff, and the page does not say why

#### Scenario: Either proof, once

- **WHEN** the link or the code of a mail has been used
- **THEN** neither signs anybody in again
- **AND** two attempts at the same moment give one session

#### Scenario: A sign-in that led to no session

- **WHEN** the link or the code is right and the identity provider starts no session, for example because many people sign in from one place
- **THEN** the page asks to try again shortly, and the same link and code still work until the mail ends
- **AND** a mail that a newer one replaced stays ended

#### Scenario: A newer mail

- **WHEN** a person asks again at the same address
- **THEN** the link and the code of the earlier mail no longer work
- **AND** a mail from another organization still does

#### Scenario: A second device

- **WHEN** the link is pressed on another device than the one that asked
- **THEN** that device alone is signed in, and its next page says once, politely announced, which account is signed in and offers to sign out
- **AND** the code works only in the browser that asked

#### Scenario: Another account is signed in

- **WHEN** a link or a code is used in a browser where a different account is signed in
- **THEN** the page says so and offers to sign out, and the link and the code still work

#### Scenario: Limits belong to one organization

- **WHEN** the limit for mails, codes or passwords is reached for an address at one organization
- **THEN** sign-in with that address at another organization is not affected
- **AND** the page gives everybody the same help: look in the spam folder, send a new email, or use a password

#### Scenario: A password

- **WHEN** a person without a donor account at the organization enters an email address and a password
- **THEN** the answer is the one for a wrong password, and no session starts
- **AND** a person with a donor account there is signed in

#### Scenario: Setting a password

- **WHEN** a person has signed in by mail
- **THEN** the person can set a password once within 60 minutes without entering an earlier one

#### Scenario: The organization's name

- **WHEN** a sign-in, password, claim or link page, or a sign-in mail, is shown for an organization's address
- **THEN** it names that organization and not Core
- **AND** a page that cannot read the name fails and does not show another one

#### Scenario: The pages around giving

- **WHEN** checkout, privacy, terms, cookies or the page about the product is shown on an organization's address
- **THEN** its title, header, footer and link preview name that organization and not Core
- **AND** the name in the header leads to the donor portal
- **AND** the legal documents keep naming the operator, and the page about the product keeps its product and license lines

#### Scenario: No organization's address

- **WHEN** a person signs in at the shared donor address, in Mission Control or in the missionary workspace
- **THEN** sign-in works as it did before this requirement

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
