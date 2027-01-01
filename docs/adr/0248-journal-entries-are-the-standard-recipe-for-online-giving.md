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
fees and payouts, except that a payout in Xero has no entry from Core (rule 3).

The owner decided the recipe. The rules below are how Core applies it.

1. **Gifts, refunds and disputes, and fees.** One summary entry for each release and
   kind. Gifts are gross for each Fund, and fees are their own expense. The other side
   is the account **Stripe balance**, a current asset that serves as the clearing
   account. One release covers one calendar month, so no entry covers two. The time
   zone of the Legal Entity decides the month, as in Core's own books. The entry's
   date is the last day that the release covers.
2. **Payouts in QuickBooks Online.** One entry for each payout, never summed. It
   debits the real bank account and credits Stripe balance with the exact amount, so
   that QuickBooks can suggest the match. Its date is the arrival day that Stripe
   names (the UTC date of `arrival_date`). Core sends it once Stripe says that the
   payout is paid, and does not wait for bank evidence. A failed payout is its own
   entry the other way, dated the day the money came back to the processor.
3. **Payouts in Xero.** Core sends no entry. The bookkeeper's bank line, coded to
   Stripe balance, is the entry. Setup names that bank line as the posting owner of
   payouts, and the month's page lists the expected deposits with day and amount. An
   entry from Core as well would count the payout twice.
4. **What is between two months stays in Stripe balance.** So instant payouts,
   payouts by hand and a payout over the end of a month need no special case. The
   page shows what the account should hold at the end of the month: the money at the
   processor and the payouts on their way to the bank.
5. **Every entry names its release, month and number** in `DocNumber` (QuickBooks
   Online) or `Narration` (Xero) and links to the release in Core. No entry holds a
   donor's name.
6. **Too many lines** are split by whole Funds, and each part balances by itself.
7. **No fallback.** Work that cannot be compiled waits with a reason. Core never
   switches silently to another object.
8. **A lost answer never books twice.** Core looks for the entry first and keeps the
   key of the first attempt as long as the provider honors it. When the facts stay
   unclear, a person decides.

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
  match for rule 2, and that a Xero bank line can be coded as rule 3 says.

## Amendments

Each clause below is edited in its own file. The rest of each record stands.

| Record                                                                     | What changes                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [ADR-0046](./0046-bounded-provider-native-posting-profiles.md)             | Journal entries are the recipe for online giving, and not only for exceptional work    |
| [ADR-0048](./0048-tenant-owned-capability-certified-qbo-carrier-plans.md)  | A journal entry is a certified recipe for online giving. Falling back to one is barred |
| [ADR-0049](./0049-tenant-owned-capability-certified-xero-carrier-plans.md) | The same for the Manual Journal                                                        |
