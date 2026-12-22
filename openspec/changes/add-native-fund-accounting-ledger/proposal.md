# Add books of record and native fund accounting

Tracking issue: [AL-3551](https://github.com/Asymmetric-al/core/issues/3551)

## Why

Core's accepted accounting text assumes that every organization keeps its books,
closes its periods and reconciles its bank in QuickBooks Online or Xero. Small
missions organizations need fund accounting with donor restrictions, and today
they pay for a second system and reconcile it against Core. Other organizations
want nothing from accounting, and the accepted text has no place for them.

## What Changes

- Each Legal Entity is in one of three states. Its books are **Not managed in
  Core** (where every entity starts), **External** (one QuickBooks Online company
  or Xero organization) or **Native** (Core's own ledger).
- For External books every accepted sentence holds. The outside company keeps the
  general ledger, the periods, the close and the final bank reconciliation.
- For Native books Core records, restricts, releases, pays, reconciles, closes
  and reports, in U.S. dollars, for U.S. nonprofit entities.
- Books never block giving. Gifts, receipts, support balances and portals work
  the same whatever an entity's books are.
- Both kinds of books take the same accounting release from Phase 20. External
  delivers it. Native posts it.
- An entity changes its books only by an approved, permanent record, and nothing
  is lost or booked twice on the way.
- In this release no agent posts to the books or sends an External release without
  a person. Later changes may open one routine kind of posting at a time.

[ADR-0246](../../../docs/adr/0246-native-nonprofit-fund-accounting-ledger.md)
records the decision and the earlier records it amends.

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

- **Phase 20** (`add-accounting-exports-reconciliation`) owns the release path that
  both kinds of books use, and delivery to QuickBooks Online and Xero.
- **Phase 12** supplies finance permissions for one Legal Entity at a time.
- **Phase 21** (`add-field-account-operations`) owns Field Accounts, expense claims
  and reimbursements.
- **Phase 15** owns deposits of cash and checks. Until it ships, Native books
  refuse them.
- **Phase 16** owns the pledge record. Until it ships, Finance records promises by
  hand.
- **A record kept outside the database, and proof that money records survive a
  restore,** must exist before the choice of books can survive one. Both must also
  work in production before the first live External connection.

## What is settled and what is open

The owner accepted this change on 22 December 2026 by the instruction to build the
agent-native plan, which calls for it. The owner also reported that the
organization's CPA had confirmed twelve accounting defaults, which the books are
built and tested on. ADR-0246 lists the points those defaults leave open for each
entity's own CPA. It also names two rules the CPA has not seen yet: the one about
releases that are due before a hard close, and the one about money in an open card
dispute. The design lists seven open questions that must be settled while the
change is built.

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

- Any change to what a Field Account is, how a support balance is worked out, or
  what a Bank Match means.

## Rollback

This change is documents only. Reverting it restores the earlier accepted text.

For the build it describes: before an entity activates Native books, going back
means abandoning the change of books, and the shadow books keep what they hold.
After activation the only way is forward, by adjusting entries or by an orderly
exit with a closing package. No rollback deletes books.
