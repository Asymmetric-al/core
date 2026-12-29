# Books Of Record Capability

## Purpose

Say where each Legal Entity's accounting books live, who may write to them, and
how an entity moves from one set of books to another without losing or doubling
anything.

## ADDED Requirements

### Requirement: Each Legal Entity Has Exactly One State Of Books

Each Legal Entity MUST be in exactly one state: Not managed in Core, External or Native. A new Legal Entity MUST start as Not managed in Core. The state belongs to the entity and never to the tenant as a whole. Whether a provider is connected MUST be shown as a condition and MUST NOT change the state.

#### Scenario: A new Legal Entity

- **WHEN** a tenant adds a Legal Entity and chooses nothing
- **THEN** its books are Not managed in Core
- **AND** Core does not present that as unfinished setup

#### Scenario: A provider connection lapses

- **WHEN** the connection of an entity with External books expires
- **THEN** its books are still External
- **AND** Finance sees that the connection needs attention

### Requirement: The Accounting Destination Says Which Books An Entity Uses

The state of an entity's books MUST be read from its current Accounting Destination on Phase 20's accounting root: none, one QuickBooks Online company or Xero organization, or Core's own ledger. Core MUST NOT keep a second register of books or of who posts to them.

#### Scenario: An entity starts Native books

- **WHEN** a person with finance authority starts Native books for a Legal Entity
- **THEN** Core's ledger becomes that entity's one current Accounting Destination
- **AND** no QuickBooks company or Xero organization is current for it at the same time

### Requirement: Books Not Managed In Core Leave No Accounting Record

For a Legal Entity whose books are Not managed in Core, Core MUST NOT keep a chart of accounts, a fiscal period, an accounting release or a journal entry, except in shadow books it rehearses on or in former books that stay readable. Core MUST NOT claim anything about where such an entity's books are or what they say. Background release and posting work MUST touch only entities that have External or Native books, or a rehearsal. Only Native books and their rehearsal MAY need a fiscal calendar.

#### Scenario: A gift to an entity without managed books

- **WHEN** a gift posts for a Legal Entity whose books are Not managed in Core and
  that is not rehearsing
- **THEN** the gift, the receipt and the support balance are complete
- **AND** no release, period or entry exists for it

### Requirement: Settlement And Bank Evidence Runs For Every Entity

Settlement and bank evidence is not books. Processor payout evidence, bank statement rows and Bank Match MUST work for every Legal Entity as Phase 20 says, whatever its books are, one whose books are Not managed in Core included.

#### Scenario: An entity without books explains a payout

- **WHEN** a processor pays out for a Legal Entity whose books are Not managed in Core
- **THEN** Finance can see which gifts, fees and refunds make up the net deposit and
  match it to the bank
- **AND** no accounting release or journal entry is made for it

### Requirement: External Books Keep Their Authority Outside Core

For External books, QuickBooks Online or Xero MUST remain the authority for the general ledger, periods and locks, the close and the final bank reconciliation. Connecting, delivering to, reconnecting and replacing a company or organization MUST follow Phase 20 as accepted, and this capability MUST NOT add a condition to them. Phase 20's rules on QuickBooks and Xero connections and currency treatment, Posting Profiles, Carrier Plans, delivery and import packages MUST apply to External books only.

#### Scenario: A provider closes a period

- **WHEN** the outside company refuses an entry because its period is closed
- **THEN** Core records that refusal and leaves the period to the outside books
- **AND** Core does not post the amount anywhere else

#### Scenario: Finance replaces a QuickBooks company

- **WHEN** Finance replaces the QuickBooks company of an entity with another one
- **THEN** Phase 20's own replacement applies as accepted
- **AND** Native books add no approval, wait or record to it

### Requirement: Native Books Make Core's Ledger The Authority

For Native books, Core's ledger MUST be the authority for the entity's accounts, periods, close, bank reconciliation, payables, net-asset classes, board designations and statements, from a stated opening date onward. Core MUST NOT claim that authority for any date before the opening.

#### Scenario: A question about a date before the opening

- **WHEN** Finance asks for a balance or statement for a date before the opening
- **THEN** Core says that its books start at the opening date
- **AND** it does not build a figure from earlier gifts

### Requirement: Books Never Block Giving

Nothing in giving, receipts, Field Accounts, the CRM or the portals MAY call, lock or wait for accounting. Closing a period MUST NOT stop a donor. Their ordinary journeys MUST succeed for every state of the books, and also when every permission on accounting data has been removed.

#### Scenario: Accounting is unavailable

- **WHEN** a donor gives, is refunded or downloads a receipt while accounting data
  cannot be read or written
- **THEN** the journey completes with the same result as on any other day

#### Scenario: A hidden dependency is introduced

- **WHEN** a change makes an ordinary journey read or lock accounting data
- **THEN** a test that removes every permission on accounting data fails

### Requirement: Each Fact Keeps Its Owner

The books MUST NOT take over a fact that another domain owns. Giving owns gifts, Funds and donor restrictions. Field Accounts own support balances, which MUST NOT be calculated from the ledger, and the ledger MUST NOT change one. Giving and Document Production own donor acknowledgments, and the books MUST NOT set a receipt's value. Accounting Operations owns the date a fact is accounted for. The books MUST name a person only by CRM Party key.

#### Scenario: A support balance and the ledger differ

- **WHEN** a missionary's support balance differs from a figure in the ledger
- **THEN** both are shown to Finance with their own source
- **AND** neither is changed to match the other

#### Scenario: A person's data is erased

- **WHEN** a tenant erases a person who appears in posted entries
- **THEN** the posted entries stay exactly as they were
- **AND** they hold no name, address or other personal detail of that person

### Requirement: What A Donor Accepted Is Read From Giving

Native books MUST read the terms a donor accepted from the Accepted Source Purpose Authority Snapshot that Giving freezes with each line of a posted gift (Phase 13). The books MUST NOT keep a second record of those terms. Giving freezes the snapshot for every Legal Entity, whatever its books, because nobody can reconstruct the terms later.

#### Scenario: An entity opens Native books years later

- **WHEN** an entity whose books were not managed in Core starts Native books
- **THEN** the terms each donor accepted can be read for every gift line that has a
  snapshot

### Requirement: One Release Serves Both Destinations

External and Native books MUST use the same kind of accounting release: Core's fixed statement of a source fact. A Native release MAY hold several facts confirmed together, each with its own intent, effect and entry, all posted or none. An External release MUST be delivered in one way only: directly, or as an import package that staff load. Each destination derives its own balanced effect from the same fact. A release MUST NOT change afterwards and MUST NOT fall back to another destination.

#### Scenario: The same gift in both kinds of books

- **WHEN** the same gift is released once for External and once for Native sample
  books
- **THEN** both agree on the amounts, the Funds and the fee
- **AND** the External effect balances for the entity and the Native entry also
  balances within every Fund

#### Scenario: A delivery fails

- **WHEN** a release for External books cannot be delivered
- **THEN** it stays with that destination and Finance sees why
- **AND** it is not posted to Core's ledger or sent another way

#### Scenario: A release cannot be expressed honestly

- **WHEN** an External release would need a balancing plug, a hidden provider
  default or the silent loss of a Fund
- **THEN** Core refuses it and names the reason

### Requirement: A Native Release Needs No Provider

A Native release MUST pass the same release fence as an External one and MUST be posted as a balanced entry. It MUST NOT need or wait for a provider connection, a Posting Profile, a Carrier Plan, a Provider Delivery Plan, a delivery lane or a network call. An External release still needs all that Phase 20 asks for.

#### Scenario: No provider is connected

- **WHEN** a gift is released for an entity with Native books in a tenant that has never
  connected QuickBooks Online or Xero
- **THEN** the release passes the fence and posts to Core's ledger

### Requirement: A Native Release Follows The Cadence Unless A Rule Holds It

Phase 20's release cadence MUST decide when a Native release posts, and there MUST NOT be a second schedule. For Native books Core MUST suggest automatic release, and the person who approves the opening confirms or changes that. A rule of these books MAY still hold a release, such as a closed period, undecided donor terms, a missing policy, or an unfinished change of books or restore. Finance MUST see each held release and the reason.

#### Scenario: Nothing holds the release

- **WHEN** a gift with settled terms posts in an open period and the entity's cadence
  is automatic
- **THEN** its Native release posts without anybody's help

#### Scenario: The organization wants to look first

- **WHEN** the entity's cadence prepares releases for staff review
- **THEN** a Native release waits for that review like any other release

#### Scenario: The period is closed

- **WHEN** a gift dated in a hard-closed period reaches the Native books
- **THEN** it is a late fact and posts only as the Correction Posting Policy allows
- **AND** Finance sees it, with the reason, until then

### Requirement: A Fact From Before The Opening Never Posts Silently

A fact dated before the opening of Native books MUST follow Phase 20's Correction Posting Policy (D11). Native books add to that policy only the period in which a late first booking is made, and MUST NOT keep a second one. The fact MUST NOT post silently as current activity.

#### Scenario: A fact from before the opening

- **WHEN** Giving posts a correction dated before the opening of the Native books
- **THEN** it is booked as the Correction Posting Policy says, with its true date
- **AND** it never appears silently as activity of the current period

### Requirement: Each Amount Is Booked At Most Once

Each real-world amount MUST be booked at most once across all the real books an entity has ever had. In Native books a correction MUST join the one chain of corrections of what it corrects, and that chain MUST NOT fork.

#### Scenario: One fact arrives twice

- **WHEN** the same source fact reaches accounting a second time, by any route
- **THEN** nothing further is booked

#### Scenario: Two corrections race

- **WHEN** two people correct the same release in Native books at the same moment
- **THEN** one correction is accepted
- **AND** the other is refused and shown the first one

### Requirement: A Gift Imported As History Gets No Release

A gift that Giving imported as history recorded outside Core MUST get no release, and neither MUST its imported refunds, as Phase 30 says, nor a later correction of it. The opening covers what is dated before it. Finance MUST book what is dated later by hand, by an entry that says which imported gifts it covers. At a close such a gift is excluded on that evidence.

#### Scenario: Gift history is imported after the opening

- **WHEN** gifts dated before the opening are imported as history after the Native books
  have opened
- **THEN** no release is made for them and nothing is booked a second time

#### Scenario: The old system took a gift after the opening

- **WHEN** the old system took a gift dated after the opening, and it is imported as
  history
- **THEN** Finance books the money it brought by an entry that names the imported gift
- **AND** a second entry for that gift is refused

### Requirement: One Owner Posts Each Kind Of Fact

For each kind of source fact, exactly one posting owner MUST post to an entity's current books: Core or a named outside process. Phase 20's rules on posting ownership and on changing the owner MUST hold as accepted for every kind of destination (ADR-0058 and Phase 20 D17), including ownership for each source account or instrument. Changing the owner MUST NOT move facts to other books or split one occurrence between two owners.

#### Scenario: The posting owner changes

- **WHEN** Core takes over a kind of fact from an outside process
- **THEN** every occurrence belongs to one posting owner only
- **AND** the former owner's bookings stay as they are

#### Scenario: One processor account moves first

- **WHEN** an entity with External books has two processor accounts and moves the
  posting of one of them to Core
- **THEN** Core posts for that account only
- **AND** the outside process stays the posting owner for the other

### Requirement: A Booking By Hand Names Its Fact

In Native books, a manual entry or an import that books a source fact MUST name that fact, and not only the file it came in. It then counts as the one booking of that fact, and a second arrival MUST be refused. A gift for which Giving records an amount is the exception: it reaches Native books only through its release, never by hand or by import. A gift in kind and a gift imported as history have their own rules.

#### Scenario: A manual entry has already booked a payout

- **WHEN** Finance has booked a payout by hand and named it, and Core's own release
  of that payout arrives later
- **THEN** the second booking is refused

#### Scenario: An import names only its file

- **WHEN** an import would book a source fact and says only which file it came in
- **THEN** Core refuses it until the fact is named

#### Scenario: An import holds a gift

- **WHEN** an import into Native books names a gift that Giving has posted
- **THEN** Core refuses that line and points to the gift's own release

#### Scenario: A trip payment is refunded

- **WHEN** Finance books the refund of a trip payment
- **THEN** the entry names Giving's record of that refund

### Requirement: A Gift In Kind Is Booked Once By Hand

Giving keeps at most a private internal value for a gift in kind, and that value MUST NOT be released to the books. So Finance MUST book the gift once, by an entry that names it, at the value the entity's policy gives. Until Giving can record a gift in kind, the entry carries its own evidence and reference instead. A record that Giving makes later MUST be linked to that entry and booked no second time.

#### Scenario: Finance books a gift in kind

- **WHEN** Finance books a gift in kind by an entry that names the gift
- **THEN** that entry is the one booking of the gift
- **AND** a second entry for it is refused

#### Scenario: Giving holds an internal value

- **WHEN** Giving keeps an internal value for a gift in kind
- **THEN** no release is made for it
- **AND** the books take the value that Finance enters under the entity's policy

#### Scenario: Giving cannot record the gift yet

- **WHEN** Finance books a gift in kind before Giving can record one, and Giving records
  it later
- **THEN** the entry stands on its own evidence and is then linked to Giving's record
- **AND** nothing further is booked

### Requirement: Only An Approved Record Moves An Entity To Or From Native Books

Only an approved and permanent record MAY move an entity to or from Native books. It uses Phase 20's dated destination replacement. Billing, an outage, a lapsed connection, a rehearsal or a restore MUST NOT move an entity's books. A person with finance authority MUST approve the change. An entity's books follow one another in a single line, and that history MUST NOT fork.

#### Scenario: Approving races abandoning

- **WHEN** one person approves a move to Native books while another abandons it
- **THEN** exactly one of the two takes effect

### Requirement: A Move To Or From Native Books Runs In Order

While an entity moves to or from Native books, Core MUST hold new releases and give every open item a named outcome. A release already frozen for the old destination MUST finish there and MUST NOT be rerouted, as Phase 20 says for every replacement. After the change Core MUST NOT prepare new work for the old books.

#### Scenario: A gift posts during the change

- **WHEN** a gift posts while a move to or from Native books is under way
- **THEN** its release waits and goes to the books that are current afterwards
- **AND** the gift and its receipt do not wait

#### Scenario: The entity leaves for books Core does not manage

- **WHEN** a gift dated after the old books end posts during a change to Not managed
  in Core, and the change is approved
- **THEN** no release is made for it

#### Scenario: A delivery was already frozen

- **WHEN** a release was frozen for QuickBooks Online before the entity moved to Native
  books
- **THEN** it finishes there or stays there as an exception
- **AND** it is never posted to Core's ledger under the same release

### Requirement: Open Items Move Only On Proof

When an entity moves to or from Native books, an open item MAY move to the new books only when Core has proved that the old books never received it. A statement by an accountant alone MUST NOT count as that proof, and neither does a package that was downloaded and may still be loaded.

#### Scenario: A downloaded import package

- **WHEN** an open item is in a package that staff downloaded but never confirmed
- **THEN** the item does not move to the new books
- **AND** Finance sees what would settle it

### Requirement: Later Facts Go To The Current Books

After an entity moves to or from Native books, a fact that is released MUST go to the current books and keep its true economic date. In such a move existing records MUST NOT change, past periods stay with the books of their time, and former books MUST stay readable and take no new work. A payout that spans the opening, a refund of an earlier gift, a gift staged before and approved after, and a correction of something the former books booked MUST each be booked once and never split by date.

#### Scenario: A payout spans the opening

- **WHEN** a processor payout covers gifts from before and after the opening
- **THEN** the payout is booked once and is not split by date

#### Scenario: A refund of a gift from before the opening

- **WHEN** a gift booked in QuickBooks Online is refunded after the entity opened
  Native books
- **THEN** the refund is booked once, in the Native books, with its true date
- **AND** the entry in QuickBooks Online is not touched

#### Scenario: A gift staged before and approved after

- **WHEN** a gift was staged before the opening and staff approve it afterwards
- **THEN** it is booked once, in the current books, with its true date
- **AND** it follows the Correction Posting Policy if that date is before the opening

#### Scenario: The former books booked something wrongly

- **WHEN** a correction is made to something that the former books booked
- **THEN** the correction is booked once, in the current books, and names what it
  corrects
- **AND** the former books stay as they are

### Requirement: Shadow Books Are Only A Rehearsal

An entity MUST be able to practise on shadow books for as long as it likes, and Core MUST NOT require it. Shadow books MUST always be labelled as a rehearsal. They MUST NOT issue a statement, deliver anything, feed a balance or count as the booking of a source fact.

#### Scenario: A gift is rehearsed

- **WHEN** a gift posts to shadow books while the entity's real books are External
- **THEN** the gift is still released to the External books
- **AND** the rehearsal posting never counts as its booking

### Requirement: Native Books Open And End On A Period Boundary

Native books MUST open, and be left, only on the first day of a fiscal period, by default of a fiscal year.

#### Scenario: The opening date is not the start of a period

- **WHEN** Finance proposes an opening in the middle of a fiscal period
- **THEN** Core refuses it and offers the first day of a period

#### Scenario: An exit in the middle of a period

- **WHEN** Finance proposes to leave Native books in the middle of a fiscal period
- **THEN** Core refuses it and offers the first day of the next period

### Requirement: Entering Native Books Takes One Of Two Paths

An entity with existing books MUST bring an opening package from them. An entity that has gifts in Core but never kept books MUST take the same path and prepare its opening from its records. The other path is for an entity that starts from nothing.

#### Scenario: The opening package has an unexplained difference

- **WHEN** an opening package and the closing balances of the outgoing books differ by
  an amount that nobody has explained
- **THEN** the entity cannot start Native books on it

#### Scenario: Gifts in Core but no books

- **WHEN** an entity has received gifts in Core and never kept books
- **THEN** it cannot start as if from nothing
- **AND** it prepares an opening from its records

### Requirement: Starting From Nothing Is Shown And Attested

An entity that starts Native books from nothing MUST show that Core holds no earlier gift, deposit, Field Account activity, release or change of books for it. A person MUST attest that the entity has no outside books, balances or obligations.

#### Scenario: Earlier Field Account activity exists

- **WHEN** an entity asks to start from nothing and Core holds Field Account
  activity for it
- **THEN** Core refuses that path and shows the activity

### Requirement: The Organization Approves Every Opening

The organization's authorized accountant or finance authority MUST approve every opening, a zero one included. An activation MUST wait while anything from a restore is unresolved, and it MUST hold back that entity alone.

#### Scenario: A zero opening

- **WHEN** an entity starts from nothing and nobody with finance authority has approved
  the zero opening
- **THEN** its Native books have not started

#### Scenario: One entity activates

- **WHEN** one Legal Entity opens Native books
- **THEN** the books of every other entity stay as they were

### Requirement: An Opening Is Never Plugged

An opening MUST balance from evidence. Core MUST NOT add an amount to make it balance, and missing evidence for a donor restriction MUST stop the activation. A mid-year opening carries the balances on that date only. Gifts dated before the opening date that Giving had posted when the opening was approved MUST NOT create it or post again, and no statement MAY span the earlier books.

#### Scenario: A restriction has no evidence

- **WHEN** an opening claims a restricted balance without the evidence the entity's
  policy asks for
- **THEN** the activation stops and Finance sees which balance is unproved

#### Scenario: A mid-year opening

- **WHEN** an entity opens Native books in the middle of its fiscal year
- **THEN** that year's statements of activity and cash flow say that they cover
  part of the year

### Requirement: Approving An Opening Releases What Came Since Its Date

Approving an opening MUST make a release to the Native books for every fact dated on or after the opening date that Core recorded before the approval, unless the former books have booked it or it was imported as history. That is part of the opening and not the optional backfill of ADR-0058. An opening MUST NOT be approved while the former books hold anything dated on or after its date, because it would be missing here.

#### Scenario: The opening is approved weeks after its date

- **WHEN** Native books open as of 1 January, Giving posts a gift on 8 January, and the
  opening is approved on 20 February
- **THEN** the approval makes its release, and it is booked once with its true date
- **AND** gifts of December stay in the opening and do not post again

#### Scenario: The former books went on too long

- **WHEN** the former books also hold gifts of January
- **THEN** the opening is not approved until those entries are taken out there or its date
  is later

### Requirement: Leaving Native Books Is Orderly

Leaving Native books MUST need a final close and a closing package that another installation can check. When an entity moves to External books, each open item MUST be carried once, and Native books stay current until all of them can be. Core MUST NOT post an opening into an outside company: the organization's authorized accountant or finance authority enters it there and attests that it ties before the change is approved. Coming back later MUST be a new opening and a new book.

#### Scenario: An entity moves to Xero

- **WHEN** an entity leaves Native books for Xero
- **THEN** each open item is carried exactly once
- **AND** the change is refused until that person attests that the opening in Xero
  ties to the closing package

### Requirement: Nothing Here Deletes Books

An unpaid platform fee MUST NOT stop recording or an orderly exit. A workspace that has Native books MUST still be able to close. Books MUST be kept when an organization leaves, and neither closing a workspace nor erasing a person MAY delete them.

#### Scenario: An unpaid platform fee

- **WHEN** a tenant's platform fee is overdue
- **THEN** the entity's books keep recording and their state does not change
- **AND** the entity can still make its final close and closing package

#### Scenario: A workspace with Native books closes

- **WHEN** an organization closes its workspace while an entity keeps Native books
- **THEN** the workspace can close, the books stay unchanged and later postings are
  refused

### Requirement: A Restore Never Revives Earlier Books

After a restore, earlier books and earlier posting owners MUST NOT come back as current for an entity that has or has had Native books. Once the platform keeps its record outside the database, that record MUST hold every change of them, and Core MUST compare it with each such entity, also one restored as Not managed in Core. If Core cannot tell which are current, that entity's accounting MUST wait for Finance.

#### Scenario: The restored database names earlier books

- **WHEN** a restored database says that an entity's former books are current and the
  outside record holds a later change
- **THEN** the former books do not become current again

#### Scenario: The restored database names an earlier posting owner

- **WHEN** a restored database says that Core writes a kind of fact and the outside
  record holds a later change to an outside process
- **THEN** Core does not book that kind of fact again

#### Scenario: The restored database knows no books

- **WHEN** a restored database says that an entity is Not managed in Core and the
  outside record holds the opening of its Native books
- **THEN** Core notices the difference and that entity's accounting waits

### Requirement: A Hold After A Restore Stays Narrow

After a restore, one missing or uncertain item MUST hold only what depends on it. No such hold MAY stop a gift, a receipt or a Field Account.

#### Scenario: Giving during the hold

- **WHEN** a donor gives while the entity's accounting is waiting
- **THEN** the gift and its receipt complete

### Requirement: Finance Sees What Its Permission Allows

Every read, export, approval and command about an entity's books MUST need a current permission for that Legal Entity. Removing the permission MUST take effect at once. Books a person may not see MUST look the same as books that do not exist, and nobody is shown part of an entity's books.

#### Scenario: Finance staff of one entity ask about another

- **WHEN** a person with finance rights for one Legal Entity asks for another
  entity's books
- **THEN** the answer is the same as for an entity that has no books

#### Scenario: A permission is removed during work

- **WHEN** a person's finance permission is removed while a command is open
- **THEN** the command is refused when it is sent

### Requirement: Finance Screens Explain Every Figure

Finance MUST work inside Mission Control and see what the entity's state and their own permission allow. Every figure MUST open its sources and add up to them. An unknown amount MUST say that it is unknown and MUST NOT be shown as zero. A posting that a person starts MUST show a preview first and stop if anything the preview relied on has changed. The finance screens MUST meet WCAG 2.2 AA.

#### Scenario: Something changes after the preview

- **WHEN** a mapping or period changes between the preview and the confirmation
- **THEN** nothing posts and Finance sees a new preview

#### Scenario: Keyboard and screen reader

- **WHEN** a person closes a period with only a keyboard and a screen reader
- **THEN** every step, state and error can be reached and is announced
