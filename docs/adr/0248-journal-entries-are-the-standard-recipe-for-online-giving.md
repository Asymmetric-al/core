# ADR-0248: Balanced journal entries are the standard recipe for online giving

**Status:** Accepted on 1 January 2027 by the owner, who said yes to journal
entries as the normal thing to send and asked to "just follow modern best
practices". Tracking issue:
[AL-1040](https://github.com/Asymmetric-al/core/issues/1040).

This records target intent. It does not say that anything is built, and it
activates no connection and no delivery. The OpenSpec change
[`add-accounting-exports-reconciliation`](../../openspec/changes/add-accounting-exports-reconciliation/proposal.md)
carries the requirements.

## Context

[ADR-0046](./0046-bounded-provider-native-posting-profiles.md) allowed a journal
entry only as an accountant's exceptional adjustment. The Phase 20 decision log
named other objects for online giving: sales receipts and deposits in QuickBooks
Online, and receive, spend and payment records in Xero.

Online giving at fund summary is a few totals for each Fund, a fee, and the money
the processor holds. A balanced journal entry says that directly. Practice differs
on how many to send:

- Planning Center, which serves churches, sends
  [one journal for each payout](https://help.planningcenter.com/en/221742-sync-payouts-to-quickbooks-online.html),
  dated the day it reached the bank. It uses the real bank account, because
  QuickBooks suggests a match only then.
- A2X sends one journal for each payout and
  [splits it at the end of a month](https://support.a2xaccounting.com/en/articles/1984021-why-does-a2x-sometimes-split-my-amazon-settlement-into-two-journals-in-quickbooks-online).
- In Xero a journal cannot touch a bank account. Xero's guide keeps the money in
  [a clearing account and codes the bank line to it](https://developer.xero.com/documentation/guides/how-to-guides/handling-payment-processor-receipts-in-xero).

## Decision

For books in QuickBooks Online or Xero, the certified standard recipe for online
giving is a balanced journal entry at fund summary: `JournalEntry` in QuickBooks
Online and `ManualJournal` in Xero. It covers gifts, refunds, disputes, processor
fees and payouts, except that a payout in Xero has no entry from Core (rule 6).

The owner decided the recipe. The rules below are how Core applies it. The OpenSpec
change has each of them with amounts.

1. **The basis.** Core's own effects count, with their days. Inside, Core has three
   accounts for money that is not in the bank yet: at the processor, on its way, and
   open disputes. Outside they are one current asset, **Stripe balance**, the clearing
   account. What only moves between the three gets no entry. The sum of the three on
   the last day is what Stripe balance should hold at the end of the month.
2. **Releases.** One for each kind and month (gifts; refunds and disputes; fees) and
   one for each payout. Each has one intent and one effect. Gifts are gross for each
   Fund, and fees are their own expense. Too many lines are split by whole Funds.
3. **Disputes.** An open or won dispute has no entry. A loss debits the Fund on the day
   of the loss. A win after a loss is its own entry the other way. The dispute fee is a
   cost on its own day.
4. **Days.** Each fact counts on its own day in the time zone of the Legal Entity, and
   an entry is dated the day of its latest fact. A payout counts on the arrival day
   that Stripe names, which is never converted and never earlier than the day it left.
   An entry in a closed period waits for the accountant.
5. **Payouts in QuickBooks Online.** One entry for each, never summed, debits the real
   bank account and credits Stripe balance, so that QuickBooks can suggest the match.
   Core sends it once Stripe says paid. A failed payout is its own entry the other way.
   Core sends neither if nothing was sent yet and the money never reached the bank.
6. **Payouts in Xero.** Core sends no entry, or the payout would count twice. The
   bookkeeper's bank line, coded to Stripe balance, is the entry and the named posting
   owner. The month's page lists the expected deposits and returns.
7. **Start and change of books.** A person confirms the three parts of Stripe balance
   and everything that the other owner books: gifts, fees, refunds, dispute results and
   payouts. Core leaves all of it out.
8. **Sending.** Each entry has a short unique reference and a link to the release, and
   no donor's name. Xero journals are sent as posted. After a lost answer Core looks for
   the entry first. When the facts stay unclear, a person decides.
9. **No fallback.** Work that cannot be compiled waits with a reason. Core never
   switches silently to another object.

Only fund summary is offered for online giving until another grain has its own
certified recipe.

## What stays

- The Canonical Accounting Effect
  ([ADR-0045](./0045-typed-posting-intents-and-canonical-accounting-effects.md)) is
  the truth. An entry only represents it.
- There is no free journal form and no recipe builder. Asym owns and certifies the
  recipe.
- Each fact has exactly one posting owner
  ([ADR-0058](./0058-source-family-posting-ownership-cutover.md)).
- The accountant's exceptional adjustment stays its own family, apart from online
  giving, although it uses the same provider object.
- Nothing is decided here for offline deposits or expenses. Journal entries are not
  their recipe.
- Native books are unchanged
  ([ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md)). Core posts their
  entries to its own ledger and sends nothing.

## Alternative not chosen

One entry for each payout with its gifts inside, as Planning Center sends. Stripe
gives no list of gifts for instant payouts and payouts by hand, and Core books a gift
in the month it was given.

## Consequences

- Xero needs the permission to write manual journals, so each connected organization
  must consent again.
- A journal line has no place for a Product or Service, and in Xero none for a
  Contact. A Carrier Plan that relies on them needs another carrier for online giving.
  This is to be confirmed in the sandbox.
- A connector or a person who already books online giving must stop at the cutover.
- Neither provider publishes a largest number of journal lines, so the limit must be
  measured.
- Two things must be tried with real test companies: that QuickBooks suggests the
  match for rule 5, and that a Xero bank line can be coded as rule 6 says.

## Amendments

Each clause below is edited in its own file. The rest of each record stands.

| Record                                                                     | What changes                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [ADR-0046](./0046-bounded-provider-native-posting-profiles.md)             | Journal entries are the recipe for online giving, and not only for exceptional work    |
| [ADR-0048](./0048-tenant-owned-capability-certified-qbo-carrier-plans.md)  | A journal entry is a certified recipe for online giving. Falling back to one is barred |
| [ADR-0049](./0049-tenant-owned-capability-certified-xero-carrier-plans.md) | The same for the Manual Journal                                                        |
| [ADR-0052](./0052-policy-bounded-compensating-accounting-releases.md)      | For online giving, when an operation needs a new provider key                          |
