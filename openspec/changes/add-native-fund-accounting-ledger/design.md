# Design: Books of record and native fund accounting

This design says what is fixed and what the builder decides. How the ledger is
stored and enforced is left to the build. Nothing here is built yet.

## Decision authority

[ADR-0246](../../../docs/adr/0246-native-nonprofit-fund-accounting-ledger.md)
holds the decision. The deltas in `specs/` hold the requirements. The Phase 20
change `add-accounting-exports-reconciliation` holds the release path and the
delivery to outside companies. Where Phase 20 text describes QuickBooks Online or
Xero as the books, it describes External books.

## What is affected

| Area                | Effect                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/api`      | Owns every accounting command and read, for External and Native books                                         |
| `packages/database` | Generated types, and the hooks that Mission Control uses. No browser client reads accounting data             |
| `supabase`          | New migrations and their database tests                                                                       |
| `apps/admin`        | Finance screens in Mission Control                                                                            |
| `apps/donor`        | No change, except that Giving records the terms a donor accepted for a gift toward a worker                   |
| `apps/missionary`   | No change                                                                                                     |
| Jobs                | Release, delivery and posting work, only for entities with books or a rehearsal                               |
| Providers           | QuickBooks Online and Xero, for External books only. Native books call no provider                            |
| Outside storage     | Changes of books and of writer, book-only entries, closes, openings and issued statements, for use in restore |

## Who owns what

| Fact                                                                   | Owner                                 |
| ---------------------------------------------------------------------- | ------------------------------------- |
| Gifts, Funds, donor restrictions, the terms a donor accepted, receipts | Giving                                |
| Support balances, expense claims, reimbursements                       | Field Accounts                        |
| People                                                                 | The CRM. The books hold a Party key   |
| The release, and the date on which a fact is accounted for             | Accounting Operations (Phase 20)      |
| Which books an entity uses, and who writes to them                     | The books-of-record capability        |
| Periods, close, reconciliation, payables, statements                   | The outside company, or Core's ledger |
| Net-asset class and board designations                                 | The same                              |

## Decisions

**1. Books are a layer that everything else can do without.** Giving locks the
Legal Entity in ordinary work. If accounting used the same lock, books would
block giving, so accounting must not. The ordinary journeys run in tests with
every accounting permission removed, so that a hidden dependency shows itself.

**2. The record of books comes before the first delivery.** Every release then
names its books and its writer from the start, and there is no delivery history to
convert. The cost is that the first live External connection waits for it. The
migration that introduces it checks for an existing destination, writer or release
and stops if it finds one.

**3. One release, two effects.** External and Native derive their own balanced
effect from the same source fact. A test compares the two on amounts, Funds and
fees. They need not be the same bytes, because a Native entry also balances in
every Fund.

**4. A late fact goes to the current books.** Choosing the books by the date of
the fact would write to books that are closed or gone. The entry keeps its true
date.

**5. The database refuses what the rules forbid.** An unbalanced entry, a changed
entry or a posting into a hard-closed period is refused by the database itself and
not only by the code above it. PostgreSQL can skip ordinary triggers and foreign
keys while it loads a backup, so posted entries are checked again after a restore.

**6. Closing counts committed facts, not numbers.** A gift with a lower number can
commit after a close has counted. A close therefore cannot rely on "everything up
to the last number". A long-lived database snapshot has the same fault, because it
decides on facts that have already changed.

**7. No plug, no guess.** An opening, a reconciliation, a payout or a restriction
that does not add up stops and says why. Where a rule needs a policy that the
entity's CPA settles, Core refuses until the entity has recorded it.

**8. In this release no agent posts without a person.** Core posts releases itself,
by the policy that people have confirmed. An agent only prepares a posting for a
person. This is a limit of the release. The commands that agents and people share
do not assume it, so that a later change can open one routine kind of posting
without a second path.

**9. Small finance teams.** One person may do both parts of a two-person rule under
a monthly review by a named person who did not keep the books. Core can prove that
two logins differ, and not that two people do. Two logins that are not linked to
the same Party look like two people, and the finance screens must not claim more.

## Security and privacy

- Every read, export, approval and command needs a current permission for that
  Legal Entity. Finance permissions come in bundles defined in code. A finance
  login does not have to be linked to a person record.
- Books a person may not see look the same as books that do not exist.
- The books hold no name, address or tax identifier. The payee tax facts that an
  export needs are read from their owner, and only a person may run that export.
- A payment that member care funds carries no care marker.
- Text inside an uploaded document is content and never an instruction.
- Bank credentials are not stored, because Core records payments and never makes
  them.

## Compatibility

- An entity that chooses nothing sees no difference.
- The accepted External behavior does not change, except that the record of books
  comes first.
- Phase 20's Bank Match keeps its meaning. Reconciliation of Native books is a
  separate feature with its own name.
- Gifts posted before an opening never post again and never create the opening.

## Migration

- Migrations only add. They replay on an empty and on a populated database.
- The migration that adds the record of books stops, and changes nothing, when it
  finds a delivery history.
- Every existing Legal Entity starts as Not managed in Core. No history is
  converted.

## Validation

- Each accounting rule has a test that fails without it.
- The expected results for one sample U.S. missions entity are worked out by
  someone, or some agent, that neither writes nor reads the posting code. They are
  never changed to fit the code, and the difference must be zero. They cover an
  opening, three closed months, a year end, an exit and a return, with processor
  payouts, payroll, accruals, an assessment month, a Field Account in deficit and a
  dollar wire abroad.
- Competing actions are tested in both orders.
- Shadow books never count as the real thing, so some rules never run on them.
  Those rules are tested on real-type books in a test database.
- A CPA's own reference books never enter the repository, because the code could
  then be fitted to them.

## Before a first real entity

- The entity's CPA has settled the open points listed in ADR-0246 and confirmed the
  two rules the CPA has not seen.
- The accounting standards this change relies on have been checked at their source
  by an independent nonprofit CPA, and that CPA's reference books match.
- The restore of the books has been rehearsed on the production configuration.
- By default, one External connection already works live. The owner keeps or drops
  this condition when the first activation is scheduled.

## Rollback

- Before activation, abandon the change of books. Shadow books keep what they hold.
- After activation, go forward only: adjusting entries, or a final close and a
  closing package.
- A build step that fails its checks is switched off for new entities. It never
  deletes entries.

## Risks

| Risk                                                                 | What limits it                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A gift is lost or doubled when it races a close or a change of books | One booking for each fact, and tests in both orders                               |
| A figure looks right and is wrong                                    | Results worked out independently, exact ties, and every figure opens its sources  |
| A small team approves its own work unnoticed                         | The monthly review, and rules that never relax                                    |
| A restore brings back old books                                      | Changes of books recorded outside the database, and a hold until Finance confirms |
| An entity starts and cannot close its year                           | It is told before it starts, for example that check deposits wait for Phase 15    |
