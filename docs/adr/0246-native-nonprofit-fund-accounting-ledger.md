# ADR-0246: Each Legal Entity chooses where its books live, and Core can keep them

**Status:** Accepted on 22 December 2026 by the owner's instruction to build the
agent-native plan. Tracking issue:
[AL-3551](https://github.com/Asymmetric-al/core/issues/3551).

This records target intent. It does not say that anything is built. The
OpenSpec change
[`add-native-fund-accounting-ledger`](../../openspec/changes/add-native-fund-accounting-ledger/proposal.md)
carries the requirements and the order of building.

## Context

Core's accepted accounting text was written for one arrangement. An
organization's books, its period close and its final bank reconciliation live in
QuickBooks Online or Xero, and Core prepares accounting and delivers it there.

That arrangement leaves two groups out.

- **Small missions organizations that need fund accounting.** They must keep
  donor-restricted money apart, release it when its purpose is met, and report by
  Fund. Today they pay for a second system, bend it into fund accounting and
  reconcile it against Core.
- **Organizations whose books Core knows nothing about.** They use Core for
  giving, receipts and support raising, and their accountant works elsewhere. The
  accepted text has no name for them.

## Decision

### 1. Three states, one per Legal Entity

The **books of record** are the one authoritative set of accounting books for a
Legal Entity. Each Legal Entity is in exactly one of three states.

| State                   | Where the books are                                               | What Core does                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Not managed in Core** | Somewhere Core does not know about                                | Keeps no chart, period, release or entry for the entity, except in shadow books it rehearses on or former books that stay readable |
| **External**            | One QuickBooks Online company or one Xero organization            | Prepares accounting releases and delivers them                                                                                     |
| **Native**              | Core's own double-entry ledger, from a stated opening date onward | Keeps the books: posts, reconciles, closes and reports in the ledger                                                               |

A Legal Entity starts as Not managed in Core. That is a complete way to use the
product and not an unfinished setup. The choice belongs to the Legal Entity and
not to the tenant, so two entities of one organization may differ.

Whether a provider is connected is a condition and not a state. A lapsed
connection does not move an entity's books.

### 2. For External books, every accepted sentence holds

QuickBooks Online or Xero owns the general ledger, the periods and their locks,
the close and the final bank reconciliation. Core delivers and never keeps a
second ledger beside it. Nothing in this record loosens that.

### 3. For Native books, Core's ledger has that authority

Core's ledger owns the entity's chart of accounts, fiscal calendar, journal
entries, periods, close, bank reconciliation, payables, card register,
net-asset classes, board designations and statements.

It does not take over what others own:

- Giving owns gifts, Funds and what a donor restricted.
- Field Accounts own a missionary's support balance. That balance is never
  calculated from the ledger, and the ledger never changes one.
- Accounting Operations owns the date on which a fact is accounted for.
- The CRM owns people. The books name a person only by Party key.

A posted entry never changes. A mistake is corrected by a reversal or by a
further entry that names the first one. An error in an earlier year of the
current Native book is corrected in that year's own period. That year's statements,
and those of later years it changes, are issued again as restated, with the
originals kept. An error from before the current book, former Native books
included, adjusts its opening net assets.

### 4. Books never block giving

A donor can give, be refunded and get a receipt, and a missionary's balance
updates, even when the books are closed, held, broken or absent. Nothing in
giving, receipts, Field Accounts, the CRM or the portals calls, locks or waits
for accounting.

### 5. One release path with two destinations

An **Accounting Release** ([ADR-0043](./0043-immutable-accounting-releases-and-exclusive-delivery-lanes.md))
is Core's fixed accounting statement of one source fact. External and Native
books use the same kind of release.

- For External books the release is delivered in one way only, as ADR-0043 says.
- For Native books it is posted as a balanced journal entry. There is no delivery
  and no network call. It posts straight away unless a rule holds it, such as a
  closed period, undecided donor terms or a missing policy. Finance sees what is
  held and why. A fact dated before the opening follows the recorded correction
  policy and never posts silently as current activity.
- Each destination derives its own balanced effect from the same fact. An
  External release balances for the entity. A Native entry balances for the
  entity and within every Fund.
- Each real-world amount is booked at most once across all of an entity's real
  books. Corrections of it form one chain that cannot fork.
- A release never falls back to another destination.
- An entry that starts in the books, such as an accrual, is a journal entry and
  not a release.

The record of which books an entity uses, and of who writes to them, exists
before the first delivery to an outside company. Every release then names its
books from the start.

### 6. One writer for each kind of fact

For each kind of source fact, exactly one writer posts to the current books:
Core, or a named outside process. A manual entry or an import that books a
source fact names that fact, and not only the file it came in. It then counts as
the one booking, and a second arrival is refused. A gift for which Giving records
an amount is the exception: it reaches Native books only through its release. A gift
in kind has no dollar value in Giving, so Finance books it once, by an entry that
names it. External books keep the accepted rules for changing writers
([ADR-0058](./0058-source-family-posting-ownership-cutover.md)).

### 7. Changing books is a recorded decision

Only an approved and permanent record of the change moves an entity to other
books. Billing, an outage, a lapsed connection, a rehearsal or a restore never
does.

- Native books open, and are left, only on the first day of a fiscal period, by
  default of a fiscal year.
- External books are entered going forward only. What was posted before the change
  began, while the entity's books were Not managed in Core, is not released to them
  afterwards. The one exception is the optional backfill of ADR-0058. What posts
  during a change from Not managed in Core waits, and is released to them once,
  unless another writer owns or has booked it.
- Every open item gets a named outcome. An item moves to the new books only when
  Core has proved that the old books never received it.
- A fact that arrives after the change goes to the current books and keeps its
  true economic date. Past periods stay with the books of their time.
- Former books stay readable and are never written again.
- An entity first practises on **shadow books**, which are labelled as a
  rehearsal. They never issue a statement, deliver anything, feed a balance or
  count as the booking of a gift.
- An entity with existing books brings an opening package and rehearses at least
  one complete close against the outgoing books, with every difference explained.
  An entity that has gifts in Core but never kept books does the same on shadow
  books alone. For an entity starting from nothing, Core shows that it holds no
  earlier activity, and a person attests that there are no outside books, balances
  or obligations. In every case the entity's CPA signs the opening, even a zero
  one, and Finance approves it. An opening is never plugged.
- Leaving Native books needs a final close and a closing package that can be
  checked elsewhere. Unpaid platform fees never stop recording or an orderly
  exit.

Every change of books and of writer is recorded outside the database. After a
restore, Core compares that record with the restored state of every Legal
Entity, and earlier books and writers never come back as current. If Core cannot
tell which are current, that entity's accounting waits for Finance, and nothing
else does. For Native books the same record holds the entries that exist only in
the books, and every opening, close, reopening and issued statement. Both sides are
compared before the books are used again.

QuickBooks Online or Xero may already hold a release that the restored
database does not know about. So after a restore that may have lost work,
unconfirmed and new External releases wait until Finance has recorded what the
lost interval released.

### 8. What the first release covers

Native books serve U.S. nonprofit entities that keep accrual books in U.S.
dollars under U.S. GAAP.

- **No foreign currency.** There are no exchange rates, no exchange gains or
  losses and no manual exchange adjustment. An entity that has its own
  foreign-currency bank account, or owes or is owed foreign currency, cannot
  start Native books yet. A U.S.-dollar account held abroad is fine. Before the
  books start, the entity's CPA confirms that every operation, field offices
  included, works in U.S. dollars.
- **Later.** Cash-basis statements, live bank feeds, customer invoices, a
  promises engine, a fixed-asset subledger, endowments, bank payment files and
  entities outside the United States are later work. The proposal lists the rest.
- **Waiting for their owner.** A kind of activity whose source has not shipped is
  refused. Until Phase 15 ships, cash and check gifts are one of them. An entity
  that banks them cannot close a year in Native books before then, unless its CPA
  has recorded an exception standard. It is told so before it starts.
- **Never.** Core does not calculate or file payroll, issue cards, move money,
  file taxes, give tax or legal advice, keep consolidated books, import old
  desktop formats, show batches of personal card transactions, score donors'
  wealth or keep a second audit ledger. For any entity whose books are not
  Native, Core is no general ledger, close system or payables ledger.

### 9. People and agents

People and agents use the same commands, and everything works with AI off. Every
finance command, read, export and approval needs a current permission for that
Legal Entity.

In this release no agent posts to the books or sends an External release without
a person, so the Tier 3 opt-in of
[ADR-0240](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
does not reach the books. Core itself posts the release of a gift, a refund or a
payout, by the accounting policy that people have confirmed, and that is not an
agent acting. The limit on agents belongs to this release. It is not a permanent
rule. A later decision may open one routine kind of posting at a time, for one
Legal Entity and one agent grant. It never covers new vendors, payments out,
policy, unclear matches, restriction judgments, close or reopen.

Five actions need a person with finance authority: changing books, replacing one
External company with another, approving an opening, reopening a hard-closed
period, and editing a vendor's bank or tax identity. An agent may prepare them
for that person, except the tax identity.

## Accounting policy

The owner reported on 22 December 2026 that the organization's CPA had confirmed
twelve accounting defaults. The books are built and tested on them. They cover
openings, corrections, fees and shared cash, missionary support, promises to
give, overseas payments, non-cash gifts and benefits, payroll and joint costs,
period ends, reporting, small teams and audit, and assessments and deficits. The
rules they settle are in the change's ledger requirements.

**The defaults leave these points open.** Each entity's own CPA settles them at
that entity's opening. Where a rule needs such a policy, Core refuses to post or
issue until the entity has recorded one.

- Openings: what evidence an opening restriction needs.
- Fees and shared cash: which Fund bears a processor fee, how pooled cash is
  shared, and advances between Funds.
- Missionary support: when a donor's preference is a restriction, whether an
  expense that came before the gift can release it, when the organization is only
  an agent, and how deficits and refunds are treated.
- Promises to give: the discount rate.
- Overseas payments: the wire fee and a partial return, control over foreign
  grants, the test for a U.S.-dollar entity, how field and partner advances are
  classed and cleared, and the policy on foreign items.
- Reporting: the location evidence for foreign activity, whether the CPA accepts
  Core's fixed definition of cash, the order in which liquidity is presented, and
  the part-year statements of a mid-year opening.

**The CPA has not yet seen two rules**, because they were written after the
defaults:

- every release from restriction that is due is posted, or a named person has
  recorded why not, before a period hard closes; and
- the money in an open card dispute is shown as a receivable from the processor,
  and revenue does not move until the dispute is lost.

Both must be settled with the entity's CPA before a first real entity relies on
Native books.

## Supersession and amendments

Each clause below is edited in its own file. The rest of each record stands.

| Record                                                                             | What changes                                                                                                                                        |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0007](./0007-undeposited-funds-deposit-model.md)                              | The general ledger and final reconciliation belong to the entity's books of record, not always to QuickBooks Online or Xero                         |
| [ADR-0043](./0043-immutable-accounting-releases-and-exclusive-delivery-lanes.md)   | One delivery lane per release is the rule for External books. A release for Native books is posted and not delivered                                |
| [ADR-0045](./0045-typed-posting-intents-and-canonical-accounting-effects.md)       | "Not a shadow general ledger" and "not a net-asset accounting engine" describe External books. Each destination derives its own effect              |
| [ADR-0051](./0051-bounded-bank-match-with-accounting-owned-reconciliation.md)      | Final reconciliation and close belong to QuickBooks Online or Xero for External books, and to Core's ledger for Native books. Bank Match is unmoved |
| [ADR-0052](./0052-policy-bounded-compensating-accounting-releases.md)              | Period locks and restatement: for Native books Core's ledger holds both                                                                             |
| [ADR-0059](./0059-accounting-ready-expense-handoff.md)                             | The books of record, not always QuickBooks Online or Xero, stay authoritative for the books                                                         |
| [ADR-0061](./0061-local-currency-first-proof-gated-multicurrency.md)               | The multicurrency path is for External books. Native books hold no foreign currency in the first release                                            |
| [ADR-0090](./0090-finance-closed-field-account-cycles.md)                          | The books of record, not always QuickBooks Online or Xero, stay authoritative for the books                                                         |
| [ADR-0099](./0099-claim-level-expense-truth-and-purpose-routed-tenant-ai.md)       | The same                                                                                                                                            |
| [ADR-0100](./0100-layered-field-account-integrity-and-cause-owned-repair.md)       | The same                                                                                                                                            |
| [ADR-0102](./0102-bounded-prospective-expense-governance-profiles.md)              | The same                                                                                                                                            |
| [ADR-0103](./0103-file-first-organization-card-transaction-evidence.md)            | The same. Native books also keep a register of the organization's cards                                                                             |
| [ADR-0109](./0109-source-authoritative-organization-support-cost-applications.md)  | The same                                                                                                                                            |
| [ADR-0110](./0110-source-mode-honest-noncash-support-realization.md)               | The same                                                                                                                                            |
| [ADR-0112](./0112-source-family-expense-field-account-effect-recognition.md)       | The same                                                                                                                                            |
| [ADR-0239](./0239-tenant-erasure-is-distinct-from-account-closure.md)              | Erasure also leaves posted journal entries in place. They name people only by Party key                                                             |
| [ADR-0240](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md) | The Tier 3 opt-in does not reach the books in this release                                                                                          |

ADR-0044, 0046 to 0050 and 0053 to 0060 otherwise stay as they are. ADR-0044
holds for every Legal Entity, whatever its books. In the others, the rules on
accounting destinations, posting profiles, carrier plans, delivery, import
packages and release timing apply to External books only. What they say about
source facts, settlement evidence and exception cases holds for both kinds of
books. So does ADR-0060's rule on who bears processor costs. In Native books the
entity's recorded policy also names the Fund, and Core waits until it has one.

Phase 20's Bank Match stays a different feature from bank reconciliation in the
ledger.

Some Phase 21 text names QuickBooks Online or Xero only to say that a Field
Account, a claim or a handoff proves nothing about the books. Such a sentence
stands for every state, because none of those is ever the books.

## Consequences

- An organization that wants nothing from accounting loses nothing. Its giving,
  receipts and field work never touch a ledger object.
- An organization on QuickBooks Online or Xero sees no change in who owns its
  books.
- A small finance team can record, restrict, release, pay, reconcile, close and
  report in Core, and can leave with its books.
- Core takes on the duties of keeping books: closed periods that stay closed,
  issued statements that can be reproduced, and a restore that is proved whole
  before it accepts a new posting.
- The first live External connection waits for the record of books and writers, for
  the record kept outside the database, and for proof in production that money
  records survive a restore.
- The accounting rules must be tested against results worked out by someone, or
  some agent, that did not write the posting code.

## Related decisions

- [ADR-0044 — Canonical Legal Entity financial boundary](./0044-canonical-legal-entity-financial-boundary.md)
- [ADR-0058 — Source-family posting ownership cutover](./0058-source-family-posting-ownership-cutover.md)
- [ADR-0238 — An AI assistant has no lane of its own](./0238-ai-assistance-has-no-lane-of-its-own.md)
- [Phase 20 accounting exports and reconciliation](../prds/sitestacker-parity/phase-20-accounting-exports-reconciliation.md)
- OpenSpec: [`add-native-fund-accounting-ledger`](../../openspec/changes/add-native-fund-accounting-ledger/proposal.md)
  and [`add-accounting-exports-reconciliation`](../../openspec/changes/add-accounting-exports-reconciliation/proposal.md)
