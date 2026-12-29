# ADR-0246: Each Legal Entity chooses where its books live, and Core can keep them

**Status:** Accepted on 22 December 2026. The owner approved this extension that
day in these words: "Native accounting should build upon the existing financial
architecture, sharing underlying functionality wherever appropriate and avoiding
redundant implementations. This is an intentional expansion of the product's
capabilities. I explicitly approve this evolution in product direction." Tracking
issue: [AL-3551](https://github.com/Asymmetric-al/core/issues/3551).

This records target intent. It does not say that anything is built. The
OpenSpec change
[`add-native-fund-accounting-ledger`](../../openspec/changes/add-native-fund-accounting-ledger/proposal.md)
carries the requirements and the order of building. On the roadmap it is
[Phase 49](../prds/sitestacker-parity/roadmap.md#phase-49).

## Context

Core's accepted accounting text was written for one arrangement. An
organization's books, its period close and its final bank reconciliation live in
QuickBooks Online or Xero, and Core prepares accounting and delivers it there.

That arrangement stays, with everything designed around it. It leaves two groups
out.

- **Small missions organizations that need fund accounting.** They must keep
  donor-restricted money apart, release it when its purpose is met, and report by
  Fund. Today they pay for a second system, bend it into fund accounting and
  reconcile it against Core.
- **Organizations whose books Core knows nothing about.** They use Core for
  giving, receipts and support raising, and their accountant works elsewhere. The
  accepted text has no name for them.

Phase 20 left room for this. Its decision D4 says that it is no general ledger
"unless a later decision expressly introduces a bounded contract". This is that
decision.

## Decision

### 1. Three choices, one per Legal Entity

The **books of record** are the one authoritative set of accounting books for a
Legal Entity. Each Legal Entity is in exactly one of three states, and its current
Accounting Destination says which.

| State                   | Accounting Destination                                            | What Core does                                                       |
| ----------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Not managed in Core** | None. Core does not know whether or where the entity keeps books  | Keeps no chart, period, release or entry for the entity              |
| **External**            | One QuickBooks Online company or one Xero organization            | Prepares accounting releases and delivers them                       |
| **Native**              | Core's own double-entry ledger, from a stated opening date onward | Keeps the books: posts, reconciles, closes and reports in the ledger |

Shadow books (section 7) and former books that stay readable are the only
exceptions to the first row.

A Legal Entity starts as Not managed in Core. That is a complete way to use the
product and not an unfinished setup. The choice belongs to the Legal Entity and
not to the tenant, so two entities of one organization may differ.

Whether a provider is connected is a condition and not a state. A lapsed
connection does not move an entity's books.

**Settlement and bank evidence is not books and runs for every entity.** What the
processor paid out, what the bank shows and how the two match (Phase 20 D9 and
D10) is the same work whatever the state is.

### 2. For External books, every accepted sentence holds

QuickBooks Online or Xero owns the general ledger, the periods and their locks,
the close and the final bank reconciliation. Core delivers and never keeps a
second ledger beside it. Nothing in this record loosens that, and nothing in it
adds a condition to connecting, delivering or replacing a QuickBooks company or
Xero organization.

### 3. For Native books, Core's ledger has that authority

Core's ledger owns the entity's chart of accounts, fiscal calendar, journal
entries, periods, close, bank reconciliation, payables, net-asset classes, board
designations and statements.

It does not take over what others own:

- Giving owns gifts, Funds and what a donor restricted.
- Field Accounts own a missionary's support balance. That balance is never
  calculated from the ledger, and the ledger never changes one.
- Field Accounts also own the organization's card evidence
  ([ADR-0103](./0103-file-first-organization-card-transaction-evidence.md)). The
  ledger holds only the card control account and the entries that clear it.
- Accounting Operations owns the date on which a fact is accounted for, and the
  bank evidence.
- The CRM owns people. The books name a person only by Party key.

A posted entry never changes. A mistake is corrected by a reversal or by a
further entry that names the first one. The organization's accountant or finance
authority judges whether an error is material. A material error in an earlier year
of the current Native book is corrected in that year's own period. That year's
statements, and those of later years it changes, are issued again as restated, with
the originals kept. A material error from before the current book, former Native
books included, adjusts its opening net assets. An immaterial error is booked openly
in the current period.

### 4. Books never block giving

A donor can give, be refunded and get a receipt, and a missionary's balance
updates, even when the books are closed, held, broken or absent. Nothing in
giving, receipts, Field Accounts, the CRM or the portals calls, locks or waits
for accounting.

### 5. One accounting root, one release path, three kinds of destination

Native books extend Phase 20. They do not stand beside it.

- **One root and one record of the choice.** The accounting root per Legal Entity
  (#1041) and its dated, non-overlapping Accounting Destination (#1047, #1048,
  #1051) say which books an entity uses. Core's ledger is a third kind of
  Accounting Destination. There is no second register of books or of writers.
- **One release.** An **Accounting Release**
  ([ADR-0043](./0043-immutable-accounting-releases-and-exclusive-delivery-lanes.md))
  is Core's fixed accounting statement of a source fact. Every destination uses
  the same Posting Intent (#1053), the same accounting policy (#1052) and the same
  release fence (#1063). A Native release may hold several source facts of one kind
  and one month that Finance reviewed and confirmed together, such as the gifts of
  October. Each of them keeps its own Posting Intent, effect and journal entry, and
  all of them post in one transaction or none does.
- **External** releases are delivered in one way only, as ADR-0043 says.
- **Native** releases are posted as balanced journal entries. There is no
  connection, Posting Profile, Carrier Plan, Provider Delivery Plan, delivery lane
  or network call. Phase 20's Designation Mapping (#1055) gives the program Fund that
  a missionary's gift posts to. For every other gift a fixed rule in the mapping
  version gives Giving's own Fund. So every Designation still resolves exactly once
  (D6), and Finance assigns only missionaries.
- **One schedule.** Phase 20's release cadence (D12) decides when a release goes
  out. For Native books Core suggests its first choice, automatic release, and the
  person who approves the opening confirms or changes that. A rule of the books can
  still hold a release, such as a closed period, undecided donor terms or a missing
  policy. Finance sees what is held and why.
- Each destination derives its own balanced effect from the same fact. An
  External release balances for the entity. A Native entry balances for the
  entity and within every Fund.
- Each real-world amount is booked at most once across all of an entity's real
  books. In Native books, corrections of it form one chain that cannot fork.
- A release never falls back to another destination.
- An entry that starts in the books, such as an accrual, is a journal entry and
  not a release.
- A fact dated before the opening follows Phase 20's Correction Posting Policy
  (D11, #1090) and never posts silently as current activity. Native books add to
  that policy only the period in which a late first booking is made.

Native books also read what Phase 20 and Phase 21 already collect. Bank
reconciliation reads the bank statement rows of #1086, and card clearing reads the
typed card rows of #1193 to #1195. The terms a donor accepted come from
Phase 13's Accepted Source Purpose Authority Snapshot on the posted gift (#695).
The ledger adds no second import, card register or copy of those terms.

### 6. One writer for each kind of fact

For each kind of source fact, exactly one posting owner posts to the current
books: Core, or a named outside process. Changing that owner follows
[ADR-0058](./0058-source-family-posting-ownership-cutover.md) (#1094 to #1096) for
every kind of destination.

In Native books, a manual entry or an import that books a source fact names that
fact, and not only the file it came in. It then counts as the one booking, and a
second arrival is refused. A gift for which Giving records an amount is the
exception: it reaches Native books only through its release. One that Giving imported
as history gets no release, as Phase 30 says: the opening covers it, or Finance books
what it brought later by an entry that names it. Giving keeps at most a private
internal value for a gift in kind, and that value is never released. So Finance
books the gift once, by an entry that names it.

### 7. Changing books is a recorded decision

Connecting, reconnecting or replacing a QuickBooks company or Xero organization
follows Phase 20 as accepted. Moving to or from Core's ledger uses the same dated
replacement (#1051) and the same optional backfill (ADR-0058). It adds only what
follows.

- A person with finance authority approves the move, and the record of it is
  permanent. Billing, an outage, a lapsed connection, a rehearsal or a restore
  never moves an entity's books.
- Native books open, and are left, only on the first day of a fiscal period, by
  default of a fiscal year.
- A release already frozen for the old destination finishes there. An open item
  moves to the new books only when Core has proved that the old books never
  received it.
- A fact that arrives after the change goes to the current books and keeps its
  true economic date. So does a fact dated on or after the opening date that Core
  recorded before the change was approved, unless the former books have booked it.
  Past periods stay with the books of their time.
- Former books stay readable and get no new work.
- An opening rests on evidence and is never plugged. An entity with existing books
  brings an opening package. An entity that has gifts in Core but never kept books
  prepares one from its records. For an entity starting from nothing, Core shows
  that it holds no earlier activity, and a person attests that there are no
  outside books, balances or obligations. The organization's authorized accountant
  or finance authority approves the opening.
- An entity can practise on **shadow books** for as long as it likes, or not at
  all. They are labelled as a rehearsal. They never issue a statement, deliver
  anything, feed a balance or count as the booking of a gift.
- Leaving Native books needs a final close and a closing package that can be
  checked elsewhere. When the new books are External, the organization's authorized
  accountant or finance authority also confirms that the opening there ties. Unpaid
  platform fees never stop recording or an orderly exit.

Entries that exist only in Native books cannot be rebuilt from Giving after a
restore. When the platform has its record outside the database (#2683), Native
books write those entries to it, with every opening, close, reopening and issued
statement. After a restore, Core compares the two before the entity's Native books
post again. That is platform work which Native books use. It is no condition for
External books.

### 8. What Native books cover

Native books serve U.S. nonprofit entities that keep accrual books in U.S.
dollars under U.S. GAAP.

- **First release.** A bookkeeper can keep one entity's books in Core for a year
  and close it: a starter chart, periods and close, balanced entries, gifts with
  their refunds, disputes, fees and payouts, opening, manual, reversing and imported
  entries, releases from restriction, exact bank reconciliation, a trial balance,
  Financial Position and Activities by Fund, and an export for the auditor.
- **Later parts of the same change.** Payables and withholding, card clearing,
  Field Account expenses, outgoing and foreign grants, installments and discounts of
  promises to give, shared costs, Functional Expenses, Cash Flows, issued statements
  that reproduce exactly, mid-year openings, leaving and coming back, and what agents
  may prepare.
- **No foreign currency.** There are no exchange rates, no exchange gains or
  losses and no manual exchange adjustment. An entity that has its own
  foreign-currency bank account, or owes or is owed foreign currency, cannot
  start Native books yet. A U.S.-dollar account held abroad is fine. The
  organization confirms in its accounting policy that every operation, field
  offices included, works in U.S. dollars.
- **Not in this change.** Cash-basis statements, live bank feeds, customer
  invoices, a promises engine, a fixed-asset subledger, endowments, bank payment
  files and entities outside the United States. The proposal lists the rest.
- **Waiting for their owner.** A kind of activity whose source has not shipped is
  refused. Until Phase 15 ships (#762, #780), gifts by cash, check, wire, bank-direct
  ACH, church remittance and stock are among them. An entity that receives them
  cannot close a year in Native books before then, and it is told so before it
  starts. Spending is not refused: until its part of the ledger ships, Finance books
  what was paid or owed by hand or by import.
- **Never.** Core does not calculate or file payroll, issue cards, move money,
  file taxes, give tax or legal advice, keep consolidated books, import old
  desktop formats, show batches of personal card transactions, score donors'
  wealth or keep a second audit ledger. For any entity whose books are not
  Native, Core is no general ledger, close system or payables ledger.

### 9. People and approvals

Every finance command, read, export and approval needs a current permission for
that Legal Entity, and every one is recorded with its actor.

**One authorized person is the default.** Native books use the approval policy
Core already has: an organization that has chosen nothing gets one approver
(`one_approver`, [ADR-0245](./0245-unified-supporter-portal-and-production-saas-readiness-seams.md) section 3,
#2896), with a reason, a confirmation and an audit record. An organization can ask
for two people, always or above an amount. Then the ledger's list of pairs says
which two acts need different people. A small team that chose two people can also
switch on a monthly review by someone who does not keep the books, and let that
stand for the second person.

Three rules hold whatever the organization chooses:

- nobody approves their own expense claim
  ([ADR-0102](./0102-bounded-prospective-expense-governance-profiles.md));
- nobody widens their own permissions; and
- an agent never counts as the second person.

### 10. Agents in Native books

People and agents use the same commands, and everything works with AI off.

In the first release no agent posts to Native books without a person. Core itself
posts the release of a gift, a refund or a payout, by the accounting policy that
people have confirmed, and that is not an agent acting. This is a limit of the
release and not a permanent rule. A later decision may open one routine kind of
posting at a time, for one Legal Entity and one agent grant. It never covers new
vendors, payments out, policy, unclear matches, restriction judgments, close or
reopen.

[ADR-0240](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
stands as accepted, for External releases as for everything else. Core offers no
autonomous grant for posting to Native books in this release.

Four actions need a person with finance authority: moving an entity to or from
Native books, approving an opening, reopening a hard-closed period, and editing a
vendor's bank or tax identity. An agent may prepare them for that person, except
the tax identity.

## Accounting policy

Phase 20 D4 decides who settles accounting policy, for every kind of books: the
organization and its accountant own it, Core offers a reviewed nonprofit preset,
and an authorized accountant or finance authority of the organization confirms each
version before it is used. Native books read that same policy (#1052).

The owner reported on 22 December 2026 that the organization's CPA had confirmed
twelve accounting defaults. The preset is built and tested on them. They cover
openings, corrections, fees and shared cash, missionary support, promises to
give, overseas payments, non-cash gifts and benefits, payroll and joint costs,
period ends, reporting, small teams and audit, and assessments and deficits. The
rules they settle are in the change's ledger requirements.

Some points differ between organizations. The preset gives a starting answer
where it can, and the organization confirms or changes it. Where a rule needs a
policy that nobody has confirmed, Core holds only what depends on it.

- Openings: what evidence an opening restriction needs.
- Fees and shared cash: which one Fund pays what the payment processor charges,
  how pooled cash is shared, and advances between Funds.
- Missionary support: when a donor's preference is a restriction, whether an
  expense that came before the gift can release it, when the organization is only
  an agent, and how deficits and refunds are treated.
- Promises to give: the discount rate.
- Overseas payments: the wire fee and a partial return, control over foreign
  grants, the test for a U.S.-dollar entity, how field and partner advances are
  classed and cleared, and the policy on foreign items.
- Reporting: the location evidence for foreign activity, Core's fixed definition of
  cash, the order in which liquidity is presented, and the part-year statements of a
  mid-year opening.

## Supersession and amendments

Each clause below is edited in its own file. The rest of each record stands.

| Record                                                                            | What changes                                                                                                                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0007](./0007-undeposited-funds-deposit-model.md)                             | The general ledger and final reconciliation belong to the entity's books of record, not always to QuickBooks Online or Xero                         |
| [ADR-0043](./0043-immutable-accounting-releases-and-exclusive-delivery-lanes.md)  | One delivery lane per release is the rule for External books. A release for Native books is posted and not delivered                                |
| [ADR-0044](./0044-canonical-legal-entity-financial-boundary.md)                   | An Accounting Destination may also be Core's own ledger                                                                                             |
| [ADR-0045](./0045-typed-posting-intents-and-canonical-accounting-effects.md)      | "Not a shadow general ledger" and "not a net-asset accounting engine" describe books that are not Native. Each destination derives its own effect   |
| [ADR-0051](./0051-bounded-bank-match-with-accounting-owned-reconciliation.md)     | Final reconciliation and close belong to QuickBooks Online or Xero for External books, and to Core's ledger for Native books. Bank Match is unmoved |
| [ADR-0052](./0052-policy-bounded-compensating-accounting-releases.md)             | Period locks and restatement: for Native books Core's ledger holds both                                                                             |
| [ADR-0059](./0059-accounting-ready-expense-handoff.md)                            | The books of record, not always QuickBooks Online or Xero, stay authoritative for the books                                                         |
| [ADR-0061](./0061-local-currency-first-proof-gated-multicurrency.md)              | The multicurrency path is for External books. Native books hold no foreign currency in the first release                                            |
| [ADR-0090](./0090-finance-closed-field-account-cycles.md)                         | The books of record, not always QuickBooks Online or Xero, stay authoritative for the books                                                         |
| [ADR-0099](./0099-claim-level-expense-truth-and-purpose-routed-tenant-ai.md)      | The same                                                                                                                                            |
| [ADR-0100](./0100-layered-field-account-integrity-and-cause-owned-repair.md)      | The same                                                                                                                                            |
| [ADR-0102](./0102-bounded-prospective-expense-governance-profiles.md)             | The same                                                                                                                                            |
| [ADR-0103](./0103-file-first-organization-card-transaction-evidence.md)           | The same. Native books clear the organization's cards from this same evidence                                                                       |
| [ADR-0109](./0109-source-authoritative-organization-support-cost-applications.md) | The same                                                                                                                                            |
| [ADR-0110](./0110-source-mode-honest-noncash-support-realization.md)              | The same                                                                                                                                            |
| [ADR-0112](./0112-source-family-expense-field-account-effect-recognition.md)      | The same                                                                                                                                            |
| [ADR-0239](./0239-tenant-erasure-is-distinct-from-account-closure.md)             | Erasure also leaves posted journal entries in place. They name people only by Party key                                                             |

ADR-0046 to 0050 and 0053 to 0060 otherwise stay as they are. What they say about
connections, provider authorization, Posting Profiles, carrier plans, delivery and
import packages applies to External books, because only those have a provider. What
they say about destinations, accounting policy, designation mapping, posting
ownership, release timing, source facts, settlement evidence and exception cases
holds for both kinds of books. So does ADR-0060's rule that the organization bears
every processor cost. In Native books the organization's policy also names the Fund
that pays it. ADR-0240 is not amended.

The decision logs of Phases 20 and 21 keep their dated prose. The Phase 20 PRD was
amended in place, and a dated section there says so. One dated founder amendment at
the top of each log says how to read it.

Phase 20's Bank Match stays a different feature from bank reconciliation in the
ledger.

Some Phase 21 text names QuickBooks Online or Xero only to say that a Field
Account, a claim or a handoff proves nothing about the books. Such a sentence
stands for every state, because none of those is ever the books.

## Consequences

- An organization that wants nothing from accounting loses nothing. Its giving,
  receipts and field work never touch a ledger object, and its payouts and bank
  evidence still work.
- An organization on QuickBooks Online or Xero sees no change.
- A small finance team can record, restrict, release, reconcile, close and report
  in Core in the first release. Later parts add paying bills and leaving with its
  books.
- Native books do not wait for a QuickBooks or Xero connection. They need the
  accounting root, the accounting policy, the Posting Intent, the designation mapping
  and the release fence.
- Core takes on the duties of keeping books: closed periods that stay closed,
  issued statements that can be reproduced, and restored books that are checked
  before they accept a new posting.
- The accounting rules must be tested against results worked out by someone, or
  some agent, that did not write the posting code.

## Related decisions

- [ADR-0044 — Canonical Legal Entity financial boundary](./0044-canonical-legal-entity-financial-boundary.md)
- [ADR-0058 — Source-family posting ownership cutover](./0058-source-family-posting-ownership-cutover.md)
- [ADR-0240 — Agents as first-class users](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
- [ADR-0245 — Unified supporter portal, starter finance role and production readiness](./0245-unified-supporter-portal-and-production-saas-readiness-seams.md)
- [ADR-0238 — An AI assistant has no lane of its own](./0238-ai-assistance-has-no-lane-of-its-own.md)
- [Phase 20 accounting exports and reconciliation](../prds/sitestacker-parity/phase-20-accounting-exports-reconciliation.md)
- OpenSpec: [`add-native-fund-accounting-ledger`](../../openspec/changes/add-native-fund-accounting-ledger/proposal.md)
  and [`add-accounting-exports-reconciliation`](../../openspec/changes/add-accounting-exports-reconciliation/proposal.md)
