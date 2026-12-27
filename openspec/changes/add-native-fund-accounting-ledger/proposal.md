# Add books of record and native fund accounting

Tracking issue: [AL-3551](https://github.com/Asymmetric-al/core/issues/3551)

## Why

Core's accepted accounting text assumes that every organization keeps its books,
closes its periods and reconciles its bank in QuickBooks Online or Xero. That
choice stays, with everything designed around it. Small missions organizations
need fund accounting with donor restrictions, and today they pay for a second
system and reconcile it against Core. Other organizations want nothing from
accounting, and the accepted text has no place for them.

## What Changes

- Each Legal Entity is in one of three states. Its books are **Not managed in
  Core** (where every entity starts), **External** (one QuickBooks Online company
  or Xero organization) or **Native** (Core's own ledger).
- For External books every accepted sentence holds and no condition is added. The
  outside company keeps the general ledger, the periods, the close and the final
  bank reconciliation.
- For Native books Core records, restricts, releases, pays, reconciles, closes
  and reports, in U.S. dollars, for U.S. nonprofit entities.
- Settlement and bank evidence is not books. It runs for every entity.
- Books never block giving. Gifts, receipts, support balances and portals work
  the same whatever an entity's books are.
- Core's ledger is a third kind of Accounting Destination on Phase 20's accounting
  root. All kinds use the same accounting release. External delivers it. Native
  posts it.
- Moving an entity to or from Native books is an approved, permanent record, and
  nothing is lost or booked twice on the way.
- One authorized person is enough by default, as in the rest of Core's finance
  work. An organization can ask for two.
- In the first release no agent posts to Native books without a person. Later
  changes may open one routine kind of posting at a time.

[ADR-0246](../../../docs/adr/0246-native-nonprofit-fund-accounting-ledger.md)
records the decision and the earlier records it amends. On the roadmap this change
is [Phase 49](../../../docs/prds/sitestacker-parity/roadmap.md#phase-49).

## What this change builds, and what it uses

Native books are built on what Phases 13, 20 and 21 already own. This change adds
only the ledger and what needs one.

| Needed                                                          | Owner, used as it is unless this says otherwise                                                                                                                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The accounting root of a Legal Entity, and its finance screen   | #1041                                                                                                                                                                                                 |
| Which books an entity uses, and replacing them                  | #1051, and the Accounting Destination record. Whichever of #1047, #1048 and this change comes first adds that record to #1041's root                                                                  |
| Who posts each kind of fact, changing that, and backfill        | #1094 to #1096 and ADR-0058                                                                                                                                                                           |
| Accounting policy versions and who confirmed them               | #1052: the same version, confirmation and effective dates. Task 2.1 adds the choices that only Native books read                                                                                      |
| The accounting meaning of a gift, refund, dispute or fee        | #1053; #1081 and #1082 for payouts; #1099 and #1100 for who bears a fee (ADR-0060)                                                                                                                    |
| The program Fund a missionary's gift posts to                   | The Designation Mapping of #1055 (ADR-0047), with no provider binding. Every other gift keeps Giving's own Fund                                                                                       |
| The release fence                                               | #1063, with no Posting Profile, Carrier Plan, delivery plan or lane                                                                                                                                   |
| When a release goes out                                         | #1092                                                                                                                                                                                                 |
| How a refund, correction or late fact is booked                 | The Correction Posting Policy (#1090) and the compensating release of #1091, without provider delivery. This change adds to that policy version only the period for a first booking that arrives late |
| Work that is held, and why                                      | Accounting Exception Cases (#1045), shown in the Release Horizon (#1093)                                                                                                                              |
| Bank statement files and rows                                   | #1086. Bank Match (#1088) keeps its own meaning                                                                                                                                                       |
| An entity's bank accounts                                       | Phase 15's `tenant_bank_accounts` (#780), created once by whichever ticket comes first                                                                                                                |
| Organization card files and rows                                | #1193 to #1195                                                                                                                                                                                        |
| Approved expenses, reimbursement obligations and their payments | The Accounting-Ready Expense Handoff, #1097 and #1098 (ADR-0059)                                                                                                                                      |
| The terms a donor accepted                                      | Phase 13's Accepted Source Purpose Authority Snapshot, #695                                                                                                                                           |
| Private files, such as uploaded bills and workpapers            | Phase 29's custody                                                                                                                                                                                    |
| The approval policy                                             | #2896                                                                                                                                                                                                 |

## Capability Deltas

- Add capability: `books-of-record`
- Add capability: `fund-accounting-ledger`
- Add one requirement to `platform-boundaries`

The active change `add-accounting-exports-reconciliation` keeps
`accounting-operations`. Its sentences that said QuickBooks Online or Xero always
owns the books are amended there, for the entities whose books are External.
`platform-product-intent` does not change: serving other sectors is a separate
decision.

## Dependencies

- **Phase 20** (`add-accounting-exports-reconciliation`) owns the accounting root,
  the destination, the policy, the designation mapping, the release and the bank
  evidence that Native books use. Native books need no QuickBooks or Xero connection.
- **Phase 13** owns the gift, its Funds and the snapshot of what the donor accepted.
- **Phase 7** owns the Legal Entity, and **Phase 12** supplies finance permissions
  for one Legal Entity at a time.

These feed Native books when they ship and do not hold up the first release:

- **Phase 21** (`add-field-account-operations`) owns Field Accounts, expense claims,
  reimbursements and organization card evidence.
- **Phase 15** owns gifts by cash, check, wire, bank-direct ACH, church remittance
  and stock, with their deposits. Until it ships, Native books refuse them.
- **Phase 16** owns the pledge record. Until it ships, Finance records promises by
  hand, as journal entries.
- **The record outside the database** (#2683) is platform work for all records that
  must survive a restore. Native books write to it once it exists.

## What is settled and what is open

The owner approved this change on 22 December 2026 as an intentional extension of
the product, and ADR-0246 quotes the approval. The owner also reported that the
organization's CPA had confirmed twelve accounting defaults, which the books are
built and tested on. ADR-0246 lists the points on which organizations differ. Each
organization settles those in its accounting policy, and its authorized accountant
or finance authority confirms it, as Phase 20 D4 says. The design lists the open
questions that must be settled while the change is built.

## Out Of Scope

Never part of Core's books:

- Calculating or filing payroll, issuing cards, moving money, filing taxes,
  legal or tax advice, consolidated books, importing old desktop formats,
  batches of personal card transactions, scoring donors' wealth, or a second
  audit ledger.

Later work, not built by this change:

- **Currency:** foreign-currency books and accounts, exchange rates, and exchange
  gains or losses.
- **Statements and periods:** cash-basis statements, a direct-method cash flow, a
  different definition of cash, short fiscal years, a separate period for audit
  adjustments, report builders, and a mid-year opening that carries the year's
  activity.
- **Payments and subledgers:** check printing, bank payment files, customer
  invoices, a promises engine, outgoing grants over several years, and a
  fixed-asset subledger.
- **Operations:** live bank feeds, OFX and QFX files, scheduled entries, more
  than two approval steps, bill approvers outside finance, forecasts, bulk
  reclassification, payroll connections, effort reporting, finance roles limited
  to one Fund, and logins for outside reviewers, who work from exports.
- **Compliance:** workpapers for Forms 1099 and 990, foreign accounts, related
  parties and unrelated income, the IRS upload file for Form 1099, Forms 8282,
  1098-C and 1042-S, and the schedule of federal awards.
- **Structures:** endowments, split-interest agreements, and entities outside the
  United States.
- **Agents:** posting to the books without a person.

Unchanged by this change:

- What a Field Account is, how a support balance is worked out, and what a Bank
  Match means.
- How an entity connects to, delivers to or replaces QuickBooks Online or Xero.

## Rollback

This change is documents only. Reverting it restores the earlier accepted text.

For the build it describes: before an entity activates Native books, going back
means abandoning the change of books, and the shadow books keep what they hold.
After activation the only way is forward, by adjusting entries or by an orderly
exit with a closing package. No rollback deletes books.
