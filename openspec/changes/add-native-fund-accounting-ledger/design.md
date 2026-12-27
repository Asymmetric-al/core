# Design: Books of record and native fund accounting

This design says what is fixed and what the builder decides. How the ledger is
stored and enforced is left to the build. tasks.md says what is built.

## Decision authority

[ADR-0246](../../../docs/adr/0246-native-nonprofit-fund-accounting-ledger.md)
holds the decision. The deltas in `specs/` hold the requirements. The Phase 20
change `add-accounting-exports-reconciliation` holds the accounting root, the
destinations, the policy, the designation mapping, the correction policy, the
release path, the bank evidence and the delivery to outside companies. Native books
extend those and do not repeat them. Where Phase 20 text describes QuickBooks Online
or Xero as the books, it describes External books.

## What is affected

| Area                | Effect                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/api`      | The ledger's commands and reads, behind Phase 20's `AccountingOperationsService`                                                                                   |
| `packages/database` | Generated types, and the hooks that Mission Control uses. No browser client reads accounting data                                                                  |
| `supabase`          | New migrations and their database tests                                                                                                                            |
| `apps/admin`        | Finance screens behind the one Accounting doorway in Mission Control                                                                                               |
| `apps/donor`        | No change                                                                                                                                                          |
| `apps/missionary`   | No change                                                                                                                                                          |
| Jobs                | Release and posting work only for entities with External or Native books, or a rehearsal. Settlement and bank evidence runs for every entity                       |
| Providers           | QuickBooks Online and Xero, for External books only. Native books call no provider                                                                                 |
| Outside storage     | The platform's record outside the database (#2683) also holds the entries that exist only in Native books, with openings, closes, reopenings and issued statements |

## Who owns what

| Fact                                                                              | Owner                                                                              |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Gifts, Funds, donor restrictions, the terms a donor accepted, receipts            | Giving                                                                             |
| Support balances, expense claims, reimbursements, organization card rows          | Field Accounts (Phase 21)                                                          |
| People                                                                            | The CRM. The books hold a Party key                                                |
| Which books an entity uses, and who posts each kind of fact                       | Accounting Operations (Phase 20): the Accounting Destination and the posting owner |
| The accounting policy, the release, and the date on which a fact is accounted for | Accounting Operations (Phase 20)                                                   |
| Payout evidence, bank statement rows and Bank Match                               | Accounting Operations (Phase 20), for every entity                                 |
| Periods, close, reconciliation, payables, statements                              | The outside company, or Core's ledger                                              |
| Net-asset class and board designations                                            | The same                                                                           |

## Decisions

**1. Books are a layer that everything else can do without.** Giving locks the
Legal Entity in ordinary work. If accounting used the same lock, books would
block giving, so accounting must not. The ordinary journeys run in tests with
every accounting permission removed, so that a hidden dependency shows itself.

**2. Core's ledger is a third kind of Accounting Destination.** Phase 20 already has
one accounting root per Legal Entity, with one dated destination at a time and one
posting owner for each kind of fact. A separate register of books and writers would
state the same facts twice, and the two could disagree. So the state of an entity's
books is read from its current destination: none, a QuickBooks company or Xero
organization, or Core's ledger. A release for Core's ledger goes through the same
fence (#1063) with no connection, Posting Profile, Carrier Plan, delivery plan or
lane. It must not wait for work that only a provider needs.

**3. One release, two effects.** External and Native derive their own balanced
effect from the same source fact. A test compares the two on amounts, Funds and
fees. They need not be the same bytes, because a Native entry also balances in
every Fund. Both come from the one compiler of #1053. For Core's ledger it also puts
the Fund on every line and refuses an effect that does not balance within each Fund.
It adds no balancing line, and there is no second compiler.

**4. A late fact goes to the current books after a move to or from Native books.**
Choosing the books by the date of the fact would write to books that are closed or
gone. The entry keeps its true date. A Native release follows Phase 20's cadence
policy, for which Core suggests automatic release, and a rule of the books can still
hold it. Finance sees what is held and why. A fact dated before the opening follows
Phase 20's Correction Posting Policy (#1090), so that it never passes silently for
current activity.

**5. The database refuses what the rules forbid.** An unbalanced entry, a changed
entry or a posting into a hard-closed period is refused by the database itself and
not only by the code above it. PostgreSQL can skip ordinary triggers and foreign
keys while it loads a backup, so posted entries are checked again after a restore.
Openings, closes, reopenings and issued statements are compared in both directions:
a close that only the outside record holds has been lost, and the restored database
cannot notice that by itself.

**6. Closing counts committed facts, not numbers.** A gift with a lower number can
commit after a close has counted. A close therefore cannot rely on "everything up
to the last number". A long-lived database snapshot has the same fault, because it
decides on facts that have already changed.

**7. No plug, no guess.** An opening, a reconciliation, a payout or a restriction
that does not add up stops and says why. Where a rule needs a policy that differs
between organizations, Core holds what depends on it until the organization's
authorized accountant or finance authority has confirmed one, as Phase 20 D4 says.

**8. In this release no agent posts without a person.** Core posts releases
itself, by the policy that people have confirmed. An agent only prepares a
posting to Native books for a person. External books keep ADR-0240 as accepted.
This is a limit of the release. The commands that agents and people share do not assume
it, so that a later change can open one routine kind of posting without a second
path. Such a change never covers new vendors, payments out, policy, unclear
matches, restriction judgments, close or reopen.

**9. One approver by default.** Many missions offices have one finance person. So
Native books read the approval policy Core already has (#2896), whose default is one
authorized approver. An organization can ask for two people, always or above an
amount, and may then let a monthly review by someone who does not keep the books
stand for the second person. Core can prove that two logins differ, and not that two
people do. Two logins that are not linked to the same Party look like two people, and
the finance screens must not claim more.

**10. A disputed gift is shared the way Giving shares a loss.** Giving spreads a
lost dispute over what is left of each gift line, as it does a refund
([ADR-0235](../../../docs/adr/0235-payment-account-onboarding-binding-lifecycle-and-disputes.md)).
The receivable uses the same shares, also when only part of the gift is
disputed. Otherwise it could not end at zero in each Fund. Two open disputes of
one gift are shared as one sum. Giving's shares then depend on which of them is
lost first, so a Fund can differ by one cent (task 5.3 clears it). An inquiry holds
no money: when it becomes a dispute, it counts from the day it became one, not from
the day of the inquiry. A refund counts from the day its money left, and while the
provider hasn't finished it, the opening waits. The opening also waits for a
difference in a refund or a dispute that the comparison with the provider found,
until staff settle it. No organization starts Native books before a person can
settle two things with a reason and an audit row (task 6.2), because both can stop an
opening for good: a provider message that Core could not finish recording, and a
refund or a dispute whose last message never came. A refund or a dispute of a payment
that Core has no gift for makes the opening wait until Giving gives up looking for the
gift. After that a refund stops nothing, and a dispute only while the provider held its
money at the opening. The gift can still come after the approval. It isn't in the opening
either, so it is a late fact, and it brings its refunds and disputes with it to the
current books (point 4).

## Security and privacy

- Every read, export, approval and command needs a current permission for that
  Legal Entity. Finance permissions come in bundles defined in code. A finance
  login does not have to be linked to a person record.
- Books a person may not see look the same as books that do not exist.
- The books hold no name, address or tax identifier. The tax facts of a payment are
  fixed on the day it is paid. An export reads the payee's name, address and tax
  identifier from their owner, and only a person may run it.
- The line of a gift toward a missionary stores which one, and no answer, audit
  record, log line or error says it. The text of an entry also holds a random value
  that only the database owner reads, and the digest of a preview leaves the
  missionary out, so no digest identifies them.
- A payment that member care funds carries no care marker.
- Text inside an uploaded document is content and never an instruction.
- Bank credentials are not stored, because Core records payments and never makes
  them.

## Compatibility

- An entity that chooses nothing sees no difference.
- The accepted External behavior does not change, and nothing is added to it.
- Phase 20's Bank Match keeps its meaning. Reconciliation of Native books is a
  separate feature with its own name.
- Gifts dated before the opening date that Giving had posted when it was approved
  never post again and never create the opening.

## Migration

- Migrations only add. They replay on an empty and on a populated database.
- A Legal Entity with no Accounting Destination is Not managed in Core. No history
  is converted, and existing QuickBooks and Xero destinations, releases and
  deliveries stay as they are.

## Validation

- Each accounting rule has a test that fails without it.
- The expected results for one sample U.S. missions entity are worked out by
  someone, or some agent, that neither writes nor reads the posting code. They
  are never changed to fit the code, and the difference must be zero. They cover
  an opening, three closed months, a year end, an exit and a return, with
  processor payouts, reconciliations, payroll, accruals, an assessment month, a
  Field Account in deficit and a dollar wire abroad.
- Competing actions are tested in both orders.
- Shadow books never count as the real thing, so some rules never run on them.
  Those rules are tested on real-type books in a test database.
- Reference books that an accountant shares never enter the repository, because the
  code could then be fitted to them.

## The first release

The first release is what one bookkeeper needs to keep one U.S. dollar entity's
books in Core for a year and close it. `tasks.md` lists it as groups 1 to 9. The
later parts, groups 10 to 17, belong to the same change and add the rest.

- It opens on the first day of a fiscal year. Mid-year openings come later, and so
  does moving between Native books and a connected QuickBooks company or Xero
  organization. Leaving Native books comes with group 16, and Core says so before
  the entity starts. Until then the entity can export its trial balance and the
  auditor's export, and its books stay in Core.
- Payroll and ordinary expenses come in as imported or manual entries. Bills,
  reimbursements and card clearing come later.
- Promises to give are journal entries with a workpaper.
- An entity that receives gifts by cash, check, wire, bank-direct ACH, church
  remittance or stock cannot close a year before Phase 15 ships (#762, #780). Core
  says so before the entity starts.
- No entity opens Native books until Giving can record a dispute above the gift's
  balance, first in Giving and then in the books (group 5), because until then such
  a message stays stopped and the opening waits for it.
- Shadow books let an entity practise. No rehearsal is required.

## Open Questions

Nothing approved so far answers these. Each must be settled before the task named
with it starts. Until then nothing here may be read as an answer.

- **An open item that can never be proved undelivered.** An item moves to Native
  books only on proof that the old books never received it. What becomes of an item
  when the old company has been closed or disconnected, so that no proof can come?
  (Task 16.3)
- **Facts that arrive while an entity changes books at a period boundary.** Leaving
  Native books needs a final close, which can only finish after the last day. Core
  holds new releases while the change is under way. The final close needs the facts
  dated before the boundary, and the old books must not get those dated after it.
  Which facts wait, and which still go to the old books? (Tasks 16.3 and 16.4)
- **A dispute that crosses an exit.** The processor took the money before the entity
  left Native books, and the dispute is decided afterwards. Which books hold the
  receivable, and what does the decision clear? (Task 16.4)
- **An unpaid bill from before the opening.** It is found after the start. Payables
  take postings only from bills, and if the error is material its correction belongs
  in opening net assets. How does the bill reach the payables control account? (Task 10.1)
- **A correction, after leaving, of something Native books booked.** The outside
  company that is current now holds no entry to correct. How is the correction
  delivered there? (Task 16.4)

## Rollback

- Before activation, abandon the change of books. Shadow books keep what they hold.
- After activation, go forward only: adjusting entries, or a final close and a
  closing package.
- A build step that fails its checks is switched off for new entities. It never
  deletes entries.

## Risks

| Risk                                                                 | What limits it                                                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A gift is lost or doubled when it races a close or a change of books | One booking for each fact, and tests in both orders                                                                                               |
| A figure looks right and is wrong                                    | Results worked out independently, exact ties, and every figure opens its sources                                                                  |
| A small team approves its own work unnoticed                         | Reason, confirmation and audit on every act, two people or a monthly review where the organization chooses them, and three rules that always hold |
| A restore brings back old books, or forgets a close                  | Openings, closes and statements also recorded outside the database and compared after a restore                                                   |
| An entity starts and cannot close its year                           | It is told before it starts, for example that check deposits wait for Phase 15                                                                    |
