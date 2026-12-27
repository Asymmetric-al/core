# Delta for Donation Lifecycle

## ADDED Requirements

### Requirement: Organization-Level Funds Are Ordinary Funds With Explicit Visibility And Restriction Class

Every organization-level fund MUST be an ordinary fund with its own Fund ID, explicit organization-level kind (distinct from missionary and reserved funds), three-state visibility (`listed`, `direct_link_only`, `hidden`) separate from status, and restriction class (`unrestricted` default, or `purpose_restricted`). Every creation of a Legal Entity MUST create its hidden starter fund in the same transaction via the one creation path; idempotent backfill MUST cover every existing Legal Entity.

#### Scenario: A new organization is provisioned or existing Legal Entities are backfilled

- GIVEN an organization is provisioned with a Legal Entity or existing Legal Entities (including seeded local ones) lack a starter organization-level fund
- WHEN provisioning or the idempotent backfill migration runs (including if re-run)
- THEN each Legal Entity has one active starter organization-level fund with its own Fund ID, organization-level kind, `unrestricted` restriction class, and `hidden` public visibility created in the same transaction
- AND a seeded local stack and a backfilled hosted database end in the same state, with the starter fund omitted from every public giving choice list until authorized staff name and list it

#### Scenario: A Legal Entity is created through the single Legal Entity creation path

- GIVEN any flow creates a Legal Entity, whether during tenant provisioning or when a later capability adds a Legal Entity to an existing organization
- WHEN that Legal Entity is created through the shared Legal Entity creation function
- THEN its active, `hidden`, `unrestricted` starter organization-level fund is created in the same database transaction with its own Fund ID
- AND if starter-fund creation fails, the transaction rolls back so no Legal Entity exists without its starter organization-level fund

#### Scenario: A donor gives to an explicitly chosen organization-level fund

- GIVEN an active organization-level fund has visibility `listed` or `direct_link_only`
- WHEN a guest or signed-in donor opens checkout for that Fund ID and completes a valid gift
- THEN checkout displays the fund's own tenant-chosen name rather than generic placeholder text
- AND donor-portal giving history and official receipt facts retain that exact Fund ID and fund name

#### Scenario: An organization records a purpose-restricted organization-level fund

- GIVEN an authorized organization administrator creates an organization-level fund
- WHEN no restriction class override is chosen, or when `purpose_restricted` is explicitly selected
- THEN the fund defaults to `unrestricted` when not overridden and persists `purpose_restricted` when selected
- AND official receipt preparation and reporting use that class for a gift to the fund

### Requirement: A Fund Keeps Its Restriction Class After Its First Gift

An authorized administrator MAY change an organization-level fund's restriction class before its first gift. Once the fund receives a gift, the governed command MUST refuse any class change and explain how to use a different class for future gifts. Official receipt preparation and reports MUST use the fund's recorded class for each gift.

#### Scenario: An administrator changes the class before the first gift

- GIVEN an organization-level fund has received no gift
- WHEN an authorized administrator changes its class from `unrestricted` to `purpose_restricted`
- THEN the governed command saves and audits the change
- AND the first gift's receipt and reports use `purpose_restricted`

#### Scenario: A class change is refused after a gift

- GIVEN an organization-level fund has received a gift
- WHEN an authorized administrator requests a different restriction class
- THEN the command refuses and explains, "This fund has received a gift. Close this fund and open another to use a different restriction class."
- AND the gift's receipt and reports still use the original class

### Requirement: Closed Fund Rule

A closed fund of any kind MUST refuse new gifts without a fallback. A gift begun before closure MUST still stage and post to that Fund ID when payment succeeds. At renewal, a recurring gift to a closed fund MUST incur no charge or redirection, and the donor and staff MUST be told so the donor can choose how to proceed. A correction MUST refuse a closed or hidden destination fund, while an authorized correction MAY move a posted line out under the usual append-only rules.

#### Scenario: A new gift names a closed fund

- GIVEN an administrator has closed a fund of any kind with a reason
- WHEN a donor starts checkout for its Fund ID
- THEN intake refuses before creating a payment intent and offers no substitute target
- AND historical gifts and issued receipts keep their original Fund ID

#### Scenario: A gift begins before closure

- GIVEN intake accepted a gift while its fund was open
- WHEN the fund closes before payment confirmation or posting
- THEN successful payment still stages and posts the gift to its original Fund ID

#### Scenario: A recurring gift comes up for renewal

- GIVEN a recurring commitment names a fund that has since closed
- WHEN its next renewal falls due
- THEN the donor incurs no charge and no other fund receives the renewal
- AND the donor and staff are told why the renewal did not go through, leaving the choice of a future designation to the donor

#### Scenario: Staff correct a posted line

- GIVEN a staff member has correction authority and the posted line is eligible for reallocation
- WHEN the proposed destination fund is closed or hidden
- THEN the correction is refused and the line keeps its designation
- AND a correction out of a closed or hidden fund to an eligible destination follows the usual append-only rules

#### Scenario: A fund with a running commitment cannot close

- GIVEN an active monthly gift names a fund of any kind, or money collected for it is not yet allocated
- WHEN an administrator tries to close the fund
- THEN the close is refused with the reason and the fund stays open

#### Scenario: A missionary fund closes while the worker's own page takes gifts

- GIVEN an administrator has closed a missionary fund
- WHEN a donor gives on the worker's own page
- THEN the gift names the ministry assignment and not the fund, and is accepted as before

### Requirement: One Rule Decides Which Targets Take A New Gift

One database rule MUST decide whether a fund or a worker takes a new gift, and every checkout command, checkout page and public fund list MUST ask it. A new one-time or monthly gift to a worker marked do not publish, or to that worker's fund, MUST be refused before any provider call, with the answer a target that does not exist gets. The mark MUST NOT stop a payment under way or a monthly gift that already runs.

#### Scenario: A donor gives to a worker marked do not publish

- GIVEN staff have marked a worker do not publish
- WHEN a guest or signed-in donor opens checkout for the worker or the worker's fund, follows an old link, repeats an earlier gift, or adds the worker as one line of several
- THEN the page and the server answer as for a target that does not exist, and no payment is created
- AND nothing in the answer names the worker or says why

#### Scenario: The mark is set after a gift was begun

- GIVEN a donor began a one-time gift or a monthly sign-up to a worker
- WHEN staff mark the worker do not publish before the payment succeeds
- THEN a signed-in donor can finish that payment, and a guest can finish it while the checkout page stays open
- AND a payment that succeeds is staged, posted and receipted for the worker

#### Scenario: A guest left an unpaid gift and comes back after the mark

- GIVEN a guest began a gift to a worker and left the checkout page before it was paid
- WHEN staff mark the worker do not publish and the guest opens the checkout page again
- THEN the page says the guest was not charged and shows the way back to the website, without asking the guest to try again

#### Scenario: A monthly gift to the worker already runs

- GIVEN an active monthly gift names a worker who is then marked do not publish
- WHEN a renewal is paid, or the donor changes the amount or card, skips, pauses or resumes
- THEN each works as before

#### Scenario: Money for the worker arrives another way

- GIVEN a worker is marked do not publish
- WHEN staff enter, import, allocate or correct a gift to the worker
- THEN the mark does not refuse it

#### Scenario: A donor gives to a restricted worker

- GIVEN a worker's level is restricted or high risk and the worker is not marked do not publish
- WHEN a donor gives to the worker
- THEN the gift is accepted and waits in review

### Requirement: An Organization-Level Fund Locks Its Legal Entity

Each organization-level fund MUST belong to exactly one Legal Entity.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-4a40220f3346282bd83b` MUST apply without exception.

#### Scenario: An organization-level fund's Legal Entity locks at the first gift

- GIVEN an organization-level fund belongs to Legal Entity A and at least one gift or money record has named that Fund ID
- WHEN an administrator attempts to reassign the fund to Legal Entity B
- THEN the server and database lock refuse the change
- AND moving future giving to Legal Entity B requires a separate organization-level fund pinned to Legal Entity B

## MODIFIED Requirements

### Requirement: A Gift Uses One Or More Exact Allocation Lines

Checkout SHALL represent a gift with one or more immutable allocation lines.
Each line MUST name exactly one valid missionary or fund designation, and the
server MUST reject a line that names neither or both. The allocation set MUST
conserve the payment group's gross amount exactly. Post-donation reallocation
is an append-only staff correction governed by `contribution-operations`, not a
donor-side edit or an in-place rewrite. Active non-hidden funds MUST be chosen
explicitly; no fallback.

#### Scenario: A donation has no valid allocation

- WHEN a donation request arrives with no allocation lines or with an invalid
  line
- THEN the server rejects it before any payment intent is created

#### Scenario: A donor splits one gift between two designations

- WHEN a donor submits two valid allocation lines whose amounts equal the
  payment group's gross amount
- THEN the server records both lines under the same gift and payment group
- AND each line retains stable identity for posting, correction, receipt facts,
  and reporting

#### Scenario: A gift needs to move after settlement

- GIVEN a posted allocation named the wrong fund or missionary
- WHEN its designation or amount must change
- THEN the change happens as an append-only recorded staff correction under
  `contribution-operations`
- AND donor-visible history derives from the corrected truth

#### Scenario: A donor chooses an active non-hidden organization-level fund

- GIVEN an active organization-level fund in the tenant has visibility `listed` or `direct_link_only`
- WHEN a donor submits an allocation line naming that Fund ID
- THEN the server accepts the line with that Fund ID as its exact fund designation
- AND the line stays immutable on staging and posting, subject only to append-only staff correction

#### Scenario: Checkout has no target or names a hidden or reserved fee-cover fund

- WHEN a checkout or donation request omits a giving target or names a `hidden` or reserved `fee_cover` fund
- THEN the server rejects the request before any payment intent is created
- AND no silent fallback selects an organization-level fund or another designation
