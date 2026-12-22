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

### Requirement: Books Not Managed In Core Leave No Accounting Record

For a Legal Entity whose books are Not managed in Core, Core MUST NOT keep a chart of accounts, a fiscal period, an accounting release or a journal entry, except in shadow books it rehearses on or in former books that stay readable. Core MUST NOT claim anything about where such an entity's books are or what they say. Background accounting work MUST touch only entities that have External or Native books, or a rehearsal. Only Native books and their rehearsal MAY need a fiscal calendar.

#### Scenario: A gift to an entity without managed books

- **WHEN** a gift posts for a Legal Entity whose books are Not managed in Core and
  that is not rehearsing
- **THEN** the gift, the receipt and the support balance are complete
- **AND** no release, period or entry exists for it

### Requirement: External Books Keep Their Authority Outside Core

For External books, QuickBooks Online or Xero MUST remain the authority for the general ledger, periods and locks, the close and the final bank reconciliation. Phase 20's rules on destinations, posting profiles, carrier plans, delivery, import packages and provider currency MUST apply to External books only. External books MUST mean exactly one company or organization at a time. Replacing it with another one is a change of books. Reconnecting the same one is not.

#### Scenario: A provider closes a period

- **WHEN** the outside company refuses an entry because its period is closed
- **THEN** Core records that refusal and leaves the period to the outside books
- **AND** Core does not post the amount anywhere else

#### Scenario: Finance connects a different company

- **WHEN** Finance tries to connect a QuickBooks company other than the one that
  holds the entity's books
- **THEN** Core treats it as a change of books and asks for that approval

### Requirement: Native Books Make Core's Ledger The Authority

For Native books, Core's ledger MUST be the authority for the entity's accounts, periods, close, bank reconciliation, payables, card register, net-asset classes, board designations and statements, from a stated opening date onward. Core MUST NOT claim that authority for any date before the opening.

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

### Requirement: What A Donor Accepted Is Recorded For Every Entity

When Giving accepts a gift toward a worker's support, it MUST record the terms the donor accepted. This MUST happen for every Legal Entity, whatever its books, because nobody can reconstruct those terms later.

#### Scenario: An entity opens Native books years later

- **WHEN** an entity whose books were not managed in Core starts Native books
- **THEN** the terms each donor accepted can be read for every gift since this
  record began

### Requirement: One Release Serves Both Destinations

External and Native books MUST use the same kind of accounting release: Core's fixed statement of one source fact. An External release MUST be delivered in one way only: directly, or as an import package that staff load. A Native release MUST be posted as a balanced entry, with no delivery and no network call. Each destination derives its own balanced effect from the same fact. A release MUST NOT change afterwards and MUST NOT fall back to another destination.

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

### Requirement: A Native Release Posts At Once Unless A Rule Holds It

A Native release MUST post at once, unless a rule of these books holds it, such as a closed period, undecided donor terms, a missing policy, or an unfinished change of books or restore. Finance MUST see each held release and the reason. A fact dated before the opening MUST follow the recorded correction policy. It MUST NOT post silently as current activity.

#### Scenario: Nothing holds the release

- **WHEN** a gift with settled terms posts in an open period
- **THEN** its Native release posts at once

#### Scenario: The period is closed

- **WHEN** a gift dated in a hard-closed period reaches the Native books
- **THEN** it is a late fact and posts only as the correction policy allows
- **AND** Finance sees it, with the reason, until then

#### Scenario: A fact from before the opening

- **WHEN** Giving posts a correction dated before the opening of the Native books
- **THEN** it is booked as the recorded correction policy says, with its true date
- **AND** it never appears silently as activity of the current period

### Requirement: Each Amount Is Booked At Most Once

Each real-world amount MUST be booked at most once across all the real books an entity has ever had. A correction MUST join the one chain of corrections of what it corrects, and that chain MUST NOT fork.

#### Scenario: One fact arrives twice

- **WHEN** the same source fact reaches accounting a second time, by any route
- **THEN** nothing further is booked

#### Scenario: Two corrections race

- **WHEN** two people correct the same release at the same moment
- **THEN** one correction is accepted
- **AND** the other is refused and shown the first one

### Requirement: One Writer Posts Each Kind Of Fact

For each kind of source fact, exactly one writer MUST post to an entity's current books: Core or a named outside process. Changing the writer MUST NOT move facts to other books or split one occurrence between two writers. For External books the accepted rules for posting ownership and for changing writers MUST hold as written (ADR-0058 and Phase 20 D17), including ownership for each source account or instrument.

#### Scenario: The writer changes

- **WHEN** Core takes over a kind of fact from an outside process
- **THEN** every occurrence belongs to one writer only
- **AND** the former writer's bookings stay as they are

#### Scenario: One processor account moves first

- **WHEN** an entity with External books has two processor accounts and moves the
  posting of one of them to Core
- **THEN** Core posts for that account only
- **AND** the outside process stays the writer for the other

### Requirement: A Booking By Hand Names Its Fact

A manual entry or an import that books a source fact MUST name that fact, and not only the file it came in. It then counts as the one booking of that fact, and a second arrival MUST be refused. A gift for which Giving records an amount is the exception: it reaches Native books only through its release, never by hand or by import. A gift in kind has no dollar value in Giving, so Finance books it once, by an entry that names the gift, at the value the entity's policy gives.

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

#### Scenario: Finance books a gift in kind

- **WHEN** Finance books a gift in kind by an entry that names the gift
- **THEN** that entry is the one booking of the gift
- **AND** a second entry for it is refused

#### Scenario: A trip payment is refunded

- **WHEN** Finance books the refund of a trip payment
- **THEN** the entry names Giving's record of that refund

### Requirement: Books And Writers Are Known Before The First Delivery

The record of which books an entity uses, and of who writes to them, MUST exist before Core delivers anything to an outside company. Every release MUST name its books and its writer from the start. Introducing that record MUST stop without changing anything if a delivery history already exists. No live External connection MAY start until the record kept outside the database, and the proof that money records survive a restore, also work in production.

#### Scenario: A database already holds deliveries

- **WHEN** the record of books is introduced in a database that already holds an
  accounting destination, a writer or a release
- **THEN** the change stops and alters nothing

#### Scenario: The outside record does not work in production yet

- **WHEN** an entity with External books is ready for its first live delivery, and
  production does not yet record changes of books outside the database
- **THEN** the live connection waits
- **AND** delivery to a test company can still be tried

### Requirement: Only An Approved Record Changes The Books

Only an approved and permanent record of the change MAY move an entity to other books. Billing, an outage, a lapsed connection, a rehearsal or a restore MUST NOT do so. A person with finance authority MUST approve the change. An entity's books follow one another in a single line, and that history MUST NOT fork.

#### Scenario: Approving races abandoning

- **WHEN** one person approves a change of books while another abandons it
- **THEN** exactly one of the two takes effect

### Requirement: A Change Of Books Runs In Order

While a change of books is under way, Core MUST hold new releases, finish the work already begun for the old books and give every open item a named outcome. Work prepared for the old books MUST be refused after the change.

#### Scenario: A gift posts during the change

- **WHEN** a gift posts while a change of books is under way
- **THEN** its release waits and goes to the books that are current afterwards
- **AND** the gift and its receipt do not wait

#### Scenario: The entity leaves for books Core does not manage

- **WHEN** a gift dated after the old books end posts during a change to Not managed
  in Core, and the change is approved
- **THEN** no release is made for it

#### Scenario: Old work arrives after the change

- **WHEN** a delivery prepared for the former books is attempted after the change
- **THEN** Core refuses it

### Requirement: Entering External Books Goes Forward Only

An entity MUST enter External books going forward only. What was posted before the change of books began, while its books were Not managed in Core, MUST NOT be released to the outside company afterwards. The one exception is ADR-0058's optional backfill, off by default and only for a frozen set proved unposted. What posts during a change from Not managed in Core waits, and is released there once after approval, unless another writer owns or has booked it.

#### Scenario: Gifts from before the entry

- **WHEN** an entity whose books were Not managed in Core enters External books
- **THEN** the gifts posted before the change began are not released to the outside
  company
- **AND** the gifts posted since it began are released there once, unless another
  writer owns or has booked them

#### Scenario: Staff backfill a proved gap

- **WHEN** authorized staff choose to backfill a frozen set of earlier gifts that is
  proved unposted in the outside books
- **THEN** only that set is released there

### Requirement: Open Items Move Only On Proof

An open item MAY move to the new books only when Core has proved that the old books never received it. A statement by an accountant alone MUST NOT count as that proof, and neither does a package that was downloaded and may still be loaded.

#### Scenario: A downloaded import package

- **WHEN** an open item is in a package that staff downloaded but never confirmed
- **THEN** the item does not move to the new books
- **AND** Finance sees what would settle it

### Requirement: Later Facts Go To The Current Books

A fact that is released after a change of books MUST go to the current books and keep its true economic date. Existing records MUST NOT change, and past periods stay with the books of their time. Former books MUST stay readable and MUST NOT be written again. A payout that spans the opening, a refund of an earlier gift, a gift staged before and approved after, and a correction of something the former books booked MUST each be booked once and never split by date.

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
- **AND** it follows the correction policy if that date is before the opening

#### Scenario: The former books booked something wrongly

- **WHEN** a correction is made to something that the former books booked
- **THEN** the correction is booked once, in the current books, and names what it
  corrects
- **AND** the former books stay as they are

### Requirement: Shadow Books Are Only A Rehearsal

An entity MUST be able to rehearse Native books on shadow books. Shadow books MUST always be labelled as a rehearsal. They MUST NOT issue a statement, deliver anything, feed a balance or count as the booking of a source fact.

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

An entity with existing books MUST bring an opening package and have rehearsed at least one complete close against the outgoing books, with every difference explained. An entity that has gifts in Core but never kept books MUST take the same path: its CPA prepares the opening, and it rehearses a complete close on shadow books alone, because there are no outgoing books to compare. The other path is for an entity that starts from nothing.

#### Scenario: The rehearsed close differs from the outgoing books

- **WHEN** a rehearsed close and the outgoing books differ by an amount that nobody
  has explained
- **THEN** the entity cannot start Native books

#### Scenario: Gifts in Core but no books

- **WHEN** an entity has received gifts in Core and never kept books
- **THEN** it cannot start as if from nothing
- **AND** its CPA prepares the opening and it rehearses a close on shadow books

### Requirement: Starting From Nothing Is Shown And Attested

An entity that starts Native books from nothing MUST show that Core holds no earlier gift, deposit, Field Account activity, release or change of books for it. A person MUST attest that the entity has no outside books, balances or obligations.

#### Scenario: Earlier Field Account activity exists

- **WHEN** an entity asks to start from nothing and Core holds Field Account
  activity for it
- **THEN** Core refuses that path and shows the activity

### Requirement: Every Opening Is Rehearsed, Signed And Approved

Every entity MUST first practise on shadow books, and every opening MUST follow a rehearsal of one complete close. The entity's CPA MUST sign the opening, a zero one included, and Finance MUST approve it. An activation MUST wait while anything from a restore is unresolved, and it MUST hold back that entity alone.

#### Scenario: A zero opening

- **WHEN** an entity that starts from nothing has rehearsed a close and its CPA has
  not signed the zero opening
- **THEN** it cannot start Native books

#### Scenario: One entity activates

- **WHEN** one Legal Entity opens Native books
- **THEN** the books of every other entity stay as they were

### Requirement: An Opening Is Never Plugged

An opening MUST balance from evidence. Core MUST NOT add an amount to make it balance, and missing evidence for a donor restriction MUST stop the activation. A mid-year opening carries the balances on that date only. Gifts recorded before the opening MUST NOT create it or post again, and no statement MAY span the earlier books.

#### Scenario: A restriction has no evidence

- **WHEN** an opening claims a restricted balance without the evidence the entity's
  policy asks for
- **THEN** the activation stops and Finance sees which balance is unproved

#### Scenario: A mid-year opening

- **WHEN** an entity opens Native books in the middle of its fiscal year
- **THEN** that year's statements of activity and cash flow say that they cover
  part of the year

### Requirement: Leaving Native Books Is Orderly

Leaving Native books MUST need a final close and a closing package that another installation can check. When an entity moves to External books, each open item MUST be carried once, and Native books stay current until all of them can be. Core MUST NOT post an opening into an outside company: the accountant enters it there and attests that it ties before the change is approved. Coming back later MUST be a new opening and a new book.

#### Scenario: An entity moves to Xero

- **WHEN** an entity leaves Native books for Xero
- **THEN** each open item is carried exactly once
- **AND** the change is refused until the accountant attests that the opening in
  Xero ties to the closing package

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

Every change of books and of writer MUST be recorded outside the database. After a restore, Core MUST compare that record with the restored state of every Legal Entity, also one restored as Not managed in Core. Earlier books and earlier writers MUST NOT come back as current. If Core cannot tell which are current, that entity's accounting MUST wait for Finance to confirm. One missing or uncertain item MUST hold only what depends on it. No such hold MAY stop a gift, a receipt or a Field Account.

#### Scenario: The restored database names earlier books

- **WHEN** a restored database says that an entity's former books are current and the
  outside record holds a later change
- **THEN** the former books do not become current again

#### Scenario: The restored database names an earlier writer

- **WHEN** a restored database says that Core writes a kind of fact and the outside
  record holds a later change to an outside process
- **THEN** Core does not book that kind of fact again

#### Scenario: The restored database knows no books

- **WHEN** a restored database says that an entity is Not managed in Core and the
  outside record holds the opening of its Native books
- **THEN** Core notices the difference and that entity's accounting waits

#### Scenario: Giving during the hold

- **WHEN** a donor gives while the entity's accounting is waiting
- **THEN** the gift and its receipt complete

### Requirement: External Releases Wait After A Restore That Lost Work

After a restore that may have lost work, every External release that was not confirmed before the snapshot, and every new one, MUST wait until Finance has recorded what the lost interval released.

#### Scenario: A release from the lost interval

- **WHEN** a restored database does not know about a release that QuickBooks Online
  already holds
- **THEN** Core delivers nothing to that company until Finance has recorded what the
  lost interval released

#### Scenario: A release that was unconfirmed at the snapshot

- **WHEN** a release was prepared before the snapshot and its delivery was not yet
  confirmed
- **THEN** it waits as well and is not sent again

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

Finance MUST work inside Mission Control and see what the entity's state and their own permission allow. Every figure MUST open its sources and add up to them. An unknown amount MUST say that it is unknown and MUST NOT be shown as zero. Every posting MUST show a preview first and stop if anything the preview relied on has changed. The finance screens MUST meet WCAG 2.2 AA.

#### Scenario: Something changes after the preview

- **WHEN** a mapping or period changes between the preview and the confirmation
- **THEN** nothing posts and Finance sees a new preview

#### Scenario: Keyboard and screen reader

- **WHEN** a person closes a period with only a keyboard and a screen reader
- **THEN** every step, state and error can be reached and is announced
