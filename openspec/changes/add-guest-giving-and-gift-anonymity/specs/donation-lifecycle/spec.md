# Delta for Donation Lifecycle

## ADDED Requirements

### Requirement: Guest Checkout Does Not Require An Account

A donor MUST be able to complete an online gift without first creating or signing into an account.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-73f178ad4e2d8cd3c1c9` MUST apply without exception.

#### Scenario: A first-time donor gives without signing in

- WHEN a visitor submits valid identity, contact, allocation, and
  Stripe-hosted payment inputs with an idempotency key
- THEN the server resolves the tenant-scoped Party at the accepted-contribution
  boundary
- AND Phase 13 records the contribution with exact legal-donor source evidence
- AND the donor can finish without creating a password or account

#### Scenario: A guest email belongs to an existing Party

- GIVEN an existing same-tenant Party is eligible for deterministic resolution
- WHEN a guest submits that Party's email
- THEN the server resolves the Party without accepting a client-selected Party
  identifier
- AND the response is indistinguishable from the first-time-donor response

#### Scenario: Checkout is abandoned

- WHEN a visitor leaves before an accepted contribution exists
- THEN no Party, account claim, membership, contribution, receipt fact,
  document, or communication is created from the abandoned attempt

### Requirement: Donors Read The Organization's Words Before A Gift Toward A Missionary

Each Legal Entity MUST be able to save one plain-text statement, the same for every missionary, that checkout shows before a gift toward one of them. The posted gift line MUST keep exactly the words the donor was shown. The statement MUST NOT show the name of a person who is withheld. A change of the words MUST NOT turn one gift into two payments.

#### Scenario: Staff write the statement

- GIVEN a staff member who may manage payment accounts and has just confirmed
  their password
- WHEN they save a text of at most 500 characters for a Legal Entity and give a
  reason
- THEN checkout shows that text from then on
- AND an audit row records who saved which version and when, with a digest of
  the text and not the text
- AND every earlier version stays readable

#### Scenario: Two staff members save at the same time

- GIVEN two staff members who opened the same statement
- WHEN both save another text
- THEN the first text is saved
- AND the second is refused, and that person sees the first text and keeps
  their own

#### Scenario: A save gets no answer

- GIVEN a staff member whose save was interrupted
- WHEN the page has read again what is saved
- THEN it drops what they wrote only if that is what is saved now
- AND otherwise it shows both, and a second save replaces what is saved

#### Scenario: The statement names a person who is withheld

- GIVEN a person whose name the organization withholds from the public
- WHEN staff save a statement with that name, in any spelling that the check of
  a Fund's public note recognizes
- THEN it is refused with a request to write it without a person's name, and the
  answer says neither whose name it is nor why
- AND a statement that was saved before the person was withheld is shown to no
  donor from then on, while staff see that donors don't see it
- AND it is shown again once the name may be shown
- AND a gift that kept those words keeps them, and Accounting doesn't show them
  in the meantime

#### Scenario: Finance decides on words that it can't see

- GIVEN a gift whose words, the note of a Fund or the statement, name a person
  who is withheld now
- WHEN Finance opens the donor terms
- THEN the page says once that these words name somebody whose name is kept
  back, and shows neither the words nor whose name it is
- AND Finance can decide with a reason, and the gift can then be released as
  after any other decision
- AND a decision on words that were really removed is still refused

#### Scenario: A reason names a person who is withheld

- GIVEN a decision on donor terms, the newest or an earlier one, whose reason
  names a person who is withheld now
- WHEN Finance opens the donor terms
- THEN the page says once for that reason that it isn't shown, and neither whom
  it names nor why
- AND the decision still counts, and its reason is shown again once the name may
  be shown

#### Scenario: A donor gives toward a missionary

- GIVEN a Legal Entity with a statement
- WHEN a guest or a signed-in donor opens checkout for one of its missionaries,
  or for a Fund that stands for one, one-time or monthly
- THEN the statement is shown once, below the recipient's name
- AND the posted gift line keeps that text and its digest

#### Scenario: There is no statement

- GIVEN a Legal Entity that saved no statement, or cleared it
- WHEN a donor opens checkout for one of its missionaries
- THEN checkout shows no words and the gift goes through
- AND the gift line says that no words were captured

#### Scenario: The words change while a donor looks at checkout

- GIVEN a checkout page that shows the statement
- WHEN staff change or clear it and the donor then gives
- THEN the request MUST return `409` with the present words
- AND no gift and no payment request is created
- AND the page shows the present words once, says where they are, and keeps what
  the donor typed
- AND it takes the words and the recipient from one new reading, and shows
  neither and takes no gift until it has that answer
- AND the donor can repeat that reading if it fails or has no answer after ten
  seconds

#### Scenario: A person is withheld while a gift is being saved

- GIVEN a gift whose words were compared with what the donor confirmed
- WHEN a person whom these words name is withheld before the lines are written
- THEN the gift keeps exactly the words that the donor confirmed
- AND no gift is saved with fewer words than its donor confirmed

#### Scenario: A Fund starts or stops standing for a missionary

- GIVEN a checkout page that shows words for the lines of a gift
- WHEN one of its Funds starts or stops standing for a missionary before the
  donor gives
- THEN the request MUST return `409` with the present words for each line
- AND the statement is captured only on the lines for which it was shown

#### Scenario: The server doesn't know the statement yet

- GIVEN a checkout page that sends the statement's digest to an older server
- WHEN the donor gives
- THEN the gift is accepted, and the words of its Funds are captured as before
- AND the missionary's line says `not_captured`, which Accounting reads as no
  words recorded, not as no words shown

#### Scenario: A donor comes back to a gift that isn't settled

- GIVEN a donor who closed the tab while the payment was being confirmed
- WHEN staff change the statement and the donor gives again
- THEN the donor is led to the first payment and no second one is created
- AND the first gift keeps the words it was accepted with
- AND the page shows only the present words and recipient, never earlier ones
- AND the browser holds no words of a gift, only their digests and places

#### Scenario: A signed-in donor tries again after a declined card

- GIVEN a signed-in donor whose card was declined, one-time or monthly
- WHEN staff change or clear the words, or the recipient has another name or
  none, and the donor gives again
- THEN the page shows the recipient and the words of the server's new answer,
  taken together, before the payment goes on
- AND the donor pays the same gift and the same payment, which keeps the words
  it was accepted with

#### Scenario: A donor comes back to a request that never made a gift

- GIVEN a donor whose request was lost before a gift existed
- WHEN the words change and the donor comes back and gives
- THEN the request MUST return `409`, and the page shows the present words
- AND the next request has the same key and the digests of these words

#### Scenario: A missionary must not be named

- GIVEN two missionaries of one Legal Entity, one of them restricted
- WHEN a donor gives toward either
- THEN the shown words, their reference and their digest are the same
- AND the reference names the Legal Entity and the version, never the missionary

### Requirement: Account Claiming Is Optional And Possession-Gated

After an accepted guest gift, the platform MAY offer a quiet, tenant-branded invitation to claim portal access.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-74b193ea80aa042133d7` MUST apply without exception.

#### Scenario: A guest chooses to claim access

- GIVEN the donor completed a guest gift
- WHEN the donor follows the optional claim action and proves possession of the
  same email under the Phase 4 contract
- THEN the tenant-scoped account binding is created atomically and audited
- AND the donor can access only the giving history authorized to that Party

#### Scenario: Claim invitation delivery fails

- GIVEN an accepted contribution already exists
- WHEN claim-invitation preparation or delivery fails
- THEN the contribution remains accepted and correct
- AND the claim invitation can be retried without creating another Party or
  contribution

### Requirement: Payment Collection Uses Stripe-Hosted UI

Checkout MUST collect card and bank credentials exclusively through a supported Stripe-hosted surface so that PAN, CVC, and bank credentials never reach Asym servers, logs, databases, analytics, or application state.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-2c2cc9104e63081050db` MUST apply without exception.

#### Scenario: A donor enters card details

- WHEN checkout renders payment collection
- THEN credentials tokenize directly with Stripe
- AND no raw card or bank credential field is submitted to an Asym endpoint

#### Scenario: The client reaches a return URL before finality

- WHEN the browser returns from the hosted payment surface before the server
  has confirmed provider finality
- THEN the UI shows the truthful pending state
- AND it does not claim that the gift posted, a receipt was issued, or a message
  was delivered

### Requirement: Gift Anonymity Is A Per-Gift Visibility Preference

A donor or authorized staff member MUST be able to mark an accepted contribution anonymous to missionary and public audiences.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-5ba28b68205fb4459e22` MUST apply without exception.

#### Scenario: A donor gives anonymously to a missionary

- WHEN a donor selects the anonymous-to-missionary choice at checkout
- THEN the accepted contribution stores that per-gift visibility fact
- AND missionary-facing output shows "Anonymous donor" without a hidden Party
  or contact identifier
- AND authorized finance output and the donor's own history retain the
  appropriate legal-donor identity

#### Scenario: Staff changes anonymity after acceptance

- WHEN authorized staff confirms a visibility correction with a reason
- THEN role-scoped projections use the corrected visibility fact
- AND the append-only audit trail preserves the prior and replacement values

#### Scenario: Staff outside finance open the list of monthly gifts

- GIVEN confirmed monthly gifts from unrestricted donors and a reader authorized
  to open the list
- AND the temporary check of the donor's setting still applies
- WHEN staff outside finance open the list of monthly gifts
- THEN a gift shows its donor when the gift is not anonymous and the donor has
  turned on no setting that hides their name
- AND a gift that is anonymous, or whose donor turned on such a setting, does
  not show its donor
- AND finance staff and administrators see the donor of each of these confirmed
  gifts from unrestricted donors
- AND no reader sees the identity of a restricted donor or one matched only by
  email

## MODIFIED Requirements

### Requirement: Receipts Follow The Governed Facts-To-Artifact-To-Delivery Pipeline

Phase 7 MUST derive one immutable, versioned official-facts record from canonical posted Phase 13 gift truth and its frozen legal-donor, Legal Entity, allocation, currency, correction, eligibility, and source identity evidence.

Every clause in `openspec/contracts/donation-lifecycle.md#contract-39e51637fba607199fb9` MUST apply without exception.

#### Scenario: An eligible gift produces an official receipt

- GIVEN Phase 13 has canonical posted gift truth and Phase 7 has issued an
  approved official-facts version
- WHEN the receipt workflow proceeds
- THEN Phase 18 creates or reuses the exact canonical artifact
- AND Phase 17 prepares governed content for that version
- AND Phase 6 dispatches through the consent-aware seam and records the outcome

#### Scenario: Rendering fails

- WHEN Phase 18 cannot create the artifact
- THEN the failure is visible and retryable under the document-production
  contract
- AND no communication falsely claims that a receipt was sent
- AND Phase 13 and Phase 7 truth remain unchanged

#### Scenario: Delivery fails

- GIVEN the canonical artifact and governed content exist
- WHEN Phase 6 cannot deliver the message
- THEN the communication event records the truthful failure
- AND retry reuses the pinned versions without duplicating the artifact or
  recomputing receipt facts

#### Scenario: The Party profile changes after issuance

- GIVEN Phase 7 issued official facts from the contribution's frozen source
  identity evidence
- WHEN the current Party name, email, or address later changes
- THEN the issued facts and canonical artifact remain historically exact
- AND current contact resolution for a new delivery remains separately owned by
  Phase 6

#### Scenario: A source correction changes official facts

- WHEN a governed Phase 13 correction changes facts relevant to an issued
  receipt
- THEN Phase 7 appends a successor facts version and determines the required
  supersede, void, or replacement effect
- AND Phase 18, Phase 17, and Phase 6 preserve exact lineage without mutating
  or silently redelivering the prior artifact

#### Scenario: A gift becomes eligible and a receipt is sent

- GIVEN canonical posted gift truth is eligible under the source-domain policy
- WHEN the source domain issues an immutable receipt-facts version
- THEN document production creates or reuses the one canonical artifact for
  that facts and template version
- AND the communication spine delivers that exact artifact idempotently and
  records the outcome

#### Scenario: A receipt send fails

- WHEN the governed delivery path rejects or fails the receipt send
- THEN the communication event records the truthful failure
- AND the canonical gift facts, receipt-facts version, and document artifact
  remain independently correct and retryable under their owning contracts

#### Scenario: A corrected gift changes an issued receipt

- WHEN an approved source-domain correction changes official receipt facts
- THEN the source domain issues a new facts version and determines the
  supersede, void, or replacement effect
- AND document production and communication preserve lineage without mutating
  or silently redelivering the prior artifact
