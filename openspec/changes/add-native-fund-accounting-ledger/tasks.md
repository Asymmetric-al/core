# Tasks

Only tasks 1.1, 1.2, 2.1, 4.1, 4.2, 4.3, 6.5, 8.1 and 8.2 are built, and the parts of
1.3, 2.2, 2.3, 3.1, 3.5, 5.1, 6.1, 6.3, 7.1 and 7.2 that they name. No entity can start
Native books yet. The readiness answer (`private.native_books_can_start`) stays "no" until the books can be
used. Every group is test-first: write the failing test, then the code. Each group
ships its commands together with the finance screens that use them.

**Groups 1 to 9 are the first release.** With them a bookkeeper can keep one U.S.
dollar entity's books in Core for a year and close it. **Groups 10 to 17 are later
parts of the same change.** They come after the first release, each on its own.
Group 18 says when a part is done.

Native books use what other phases build. Where a task names a ticket of Phase 13,
20 or 21, that ticket builds the shared part and is ticked there. The task here adds
only what the ledger needs.

## 1. Core's ledger as an Accounting Destination

Needs the accounting root (#1041).

- [x] 1.1 Add Core's ledger as a third kind of Accounting Destination beside a
      QuickBooks company and a Xero organization (#1047, #1048). It takes the same
      dated, non-overlapping place on the root. Whichever of this task, #1047 and
      #1048 comes first adds the destination record to #1041's root. This task waits
      for neither connection. A Legal Entity without a destination is Not managed in
      Core. Add no second register of books or of writers.
- [x] 1.2 Make starting Native books an act of a person with finance authority, for
      one Legal Entity, and prove that its neighbours are untouched. Race approving
      a start against abandoning it, in both orders. Refuse an entity with foreign
      items, an unconfirmed field office or another basis, and until group 16 ships
      also one whose current destination is a QuickBooks company or a Xero
      organization. Until then, tell the entity before it starts that it cannot yet
      move from Native books to other books.
- [ ] 1.3 Let a release for Core's ledger pass the release fence (#1063) with no
      connection, Posting Profile, Carrier Plan, Provider Delivery Plan or lane.
      Prove that a QuickBooks and a Xero release still need all of them. Built and
      tested: a person reviews a month's gifts (#1062) and releases them to Core's
      ledger (#1063), and the database accepts a release for no other destination.
      Not built: the QuickBooks and Xero releases, and so the proof about them.
- [ ] 1.4 Read the approval policy that Core already has (#2896), with one approver as
      the default. Apply the list of pairs, the amount and the monthly review where an
      organization asks for two people, and prove the three rules that always hold.
- [ ] 1.5 Add shadow books for practice, and prove that they never deliver, issue,
      feed a balance or count as a booking.
- [x] 1.6 Run the giving, receipt, Field Account, CRM and portal journeys with every
      accounting permission removed, and prove that a planted dependency fails.
- [ ] 1.7 Prove that payout evidence, bank statement import and Bank Match (#1080 to
      #1084, #1086, #1088 and #1089) work for an entity whose books are Not managed in
      Core.

## 2. Chart of accounts and Funds

Needs the accounting policy (#1052).

- [x] 2.1 Offer a starter chart of accounts that finds every account by its role,
      from the confirmed policy version. Add to #1052's policy version the choices that
      ADR-0246 lists for Native books, the year-end exception standard, and the amount
      above which uncorrected differences are referred. For QuickBooks and Xero
      #1052's limits stand, its bar on materiality thresholds included. Core still
      never judges materiality.
- [ ] 2.2 Use Giving's Funds with their live restriction class, and add only what
      accounting needs: the program Fund for a missionary's support (#1055), and
      board designations. The mapping has no provider binding and does not wait for
      a Posting Profile. The live Funds and the board designations are built. Built with
      #1055: Finance chooses the program Fund of each missionary, and every other
      Designation resolves to its own Fund. A missionary's gift posts to that Fund (5.1).
- [ ] 2.3 Hold what depends on a policy that nobody has confirmed, and tell Finance.
      Test both the refusal and the posting. The refusal is built and tested through
      the one admission every posting asks. Posting by hand is built and tested; telling
      Finance what a held gift waits for comes with group 5.

## 3. Periods and close

The commands come first. The full close is finished last, because it counts what
groups 5 to 8 book.

- [ ] 3.1 Add the fiscal calendar, soft close and hard close. Hold a release dated in
      a soft-closed period until a person with that permission lets it post. The
      calendar, the soft close and the one answer every posting asks about its
      date are built and tested; the hard close is not, and the held release comes
      with the gifts of group 5.
- [ ] 3.2 Refuse a hard close for each reason in the requirements that applies to the
      activity the books hold, with one test for each reason. Until group 11 ships,
      take the attestation of what is owed on cards instead of the card tests.
- [ ] 3.3 Race a late gift against a close, in both orders, with nothing lost or
      counted twice.
- [ ] 3.4 Close a year without closing entries. Refuse the last period while a bank
      account is unexplained, also when an earlier month closed on an accepted
      exception.
- [ ] 3.5 Reopen with a reason. Book late facts openly, by the period that the
      Correction Posting Policy (#1090) sets for a late first booking. That is no
      seventh Correction Cause and no second policy. Correct a material error in an
      earlier year in that year's own period, and book an immaterial one in the
      current period. Adjust the opening net assets of the book for a material error
      from before it, and reopen the years that have closed since. Reopening a
      period with a reason, and what goes out of date with it, is built and tested;
      so are the corrections by hand. Late facts of Giving come with group 5.

## 4. Entries

- [x] 4.1 Make the database refuse an entry that is unbalanced, unbalanced within a
      Fund, or changed after posting. Write the audit record in the same
      transaction.
- [x] 4.2 Post the same request once, and refuse it when it comes back with other
      content.
- [x] 4.3 Correct by an exact reversal or a linked entry only.
- [ ] 4.4 After a restore, check every posted entry again, against its source where it
      has one, before the books post.

## 5. Gifts, refunds, disputes, fees and payouts

Needs the typed Posting Intents (#1053), the payout evidence (#1081, #1082), the
correction policy (#1090), the compensating release (#1091) without provider delivery,
and the terms the donor accepted, saved on the posted gift (#695). The restrictions
by the donor's terms (the first part of 7.1) and the hold of 7.3 are built before 5.1
and 6.1.

- [ ] 5.1 Post gifts, refunds and corrections from their releases, each line with
      its Fund. Book a conditional gift, and money held only as an agent, as a
      liability. Test a refund of each: for a conditional gift before, halfway and
      after its condition is met, and for agent money before and after it was passed
      on. Compare the result with the External effect of the same fact. Built so far:
      a release posts each gift in its own transaction, as income or as one of the
      two liabilities. A gift toward a missionary posts to the program Fund, and its
      line names the ministry assignment that Giving froze on the gift; the Support
      Assignment of Phase 21 is reached from it once the two are linked. Finance can
      review and release refunds, including the return of a failed refund. A refund
      lowers the gift's own restriction and shows any shortfall per restriction. A
      refund of a restricted gift from before the opening still waits with
      `opening_restriction_unknown` because B5 has no way to name which opening
      restriction holds it yet; corrections and comparison with External books also
      remain open.
- [ ] 5.2 Follow the entity's release cadence (#1092), and hold a release that a rule
      of the books stops, with the reason shown to Finance. Where the cadence asks
      for review, use the Release Candidate and the first two review steps of #1062,
      without a provider preview.
- [ ] 5.3 Book the processor's fees (#1099), processor payouts and disputes, and a
      payout that fails, is cancelled or is reversed. Test a dispute after a partial
      refund, one over part of a gift, one won after it was lost, one on a gift that
      moves to another Fund, one on a conditional gift, and one that was open at the
      opening.
- [ ] 5.4 Share a payout that names no gifts (#1082), and move the exact rest when a
      payout sweeps everything.
- [ ] 5.5 Keep gifts by cash, check, wire, bank-direct ACH, church remittance and
      stock refused until Phase 15 ships them (#762, #780). Tell an entity that
      receives them, before it starts, that it cannot close a year until then.

## 6. Openings, entries by hand and imports

- [ ] 6.1 Open on the first day of a fiscal year: for an entity with existing books,
      for one that has gifts in Core and never kept books, and for one starting from
      nothing. The organization's accountant or finance authority approves. Until
      group 10 ships, carry amounts owed to vendors at the opening in an ordinary
      accrued-expenses account, with the list of unpaid bills as evidence. The first
      slice of 1.2 offers only the first day of the present or the next fiscal year as
      the opening date. The approver chooses here how often restrictions are released.
      Built and tested: the three ways to open, the balances with the evidence for
      each, the approval that posts one balanced opening entry, and the refusal while
      Core holds gifts dated since the opening, or a refund, a dispute or another
      change of an earlier gift since then (6.2). Not built: the choice of how
      often restrictions are released.
- [ ] 6.2 Book once each: a payout that spans the opening, a refund of an earlier
      gift, a gift staged before the opening and approved after it, and a gift dated
      after the opening date that Giving posted before the opening was approved.
      Refuse an opening while the former books hold anything dated on or after its
      date. Prove that gift history imported after the opening gets no release and is
      booked no second time. Let a person settle a refund or dispute message that
      Giving will never work off, and a refund or dispute that Core still has as open
      because the provider's last message never came, with a reason and an audit row:
      until then an opening waits for it, and nobody can end that wait by hand. A
      dismissed difference changes nothing in what Core has recorded. Decide before any
      books can start what happens to a gift, a refund or a dispute that Giving is
      writing at the moment of the approval: Giving takes no lock that the approval
      could wait for, so the approval doesn't see it. A gift that arrives after the
      approval brings its refunds and disputes with it, also those that Giving had given
      up on: book all of them in the current books.
- [ ] 6.3 Add manual and reversing entries, with a preview. Book a gift in kind once,
      by an entry that names it. Record a promise as a journal entry with a
      workpaper. Add the two entries that move a posted gift's amount: from its
      liability to revenue when a condition is met, and from revenue to the
      receivable of a promise. Refuse one that moves more than is there or crosses
      Funds, and test a refund of a payment that was moved to a promise. Manual and
      reversing entries with a preview are built and tested; the gift in kind, the
      promise and the two entries that move a gift's amount are not. An organization
      that asks for two people can't post by hand yet: nothing holds an entry until
      the second person approves it.
- [ ] 6.4 Import payroll and other journals once each, so that payroll and ordinary
      expenses are in the books. Race an import against a release that books the same
      fact, in both orders.
- [x] 6.5 Say on every expense line whether it is program, management or
      fundraising, and its Schedule F region when the activity is abroad, so that
      later statements need no second pass. A cost that serves several of these can
      wait in a shared-cost pool, and is moved out by hand within its Fund. Each
      month shows what its pool still holds; the refusal at a hard close comes with
      3.2, and the allocation with 14.1.

## 7. Releases from restriction

- [ ] 7.1 Add restrictions by the donor's terms, releases from restriction,
      transfers between Funds with equivalent terms, and authorized loans between
      Funds. Release a gift for a building or equipment when the asset is placed in
      service. The first part lets a person decide, for each distinct set of terms in
      a Fund, whether it restricts the money, whether it sets a condition and whose
      money it is. Finance can release against evidence and record why an expense
      was set aside. For an opening restriction with a last day, Finance says whether
      the date alone ends it. Transfers, loans and the asset register remain open.
- [ ] 7.2 Test a limit on the entry's own date and on every later date. Race a
      release against a transfer, and two releases against one expense. Two releases
      now compete for one expense or one restriction, and a refund can race a release.
      The race with a transfer is still open.
- [x] 7.3 Hold the accounting of a gift whose terms are unclear, without holding the
      gift, its receipt or the missionary's balance.

## 8. Bank reconciliation

Needs the bank statement import (#1086).

- [x] 8.1 Read the statement rows that #1086 imports, propose matches and reconcile
      to 0.00. Add no second import. Bank Match (#1088) keeps its meaning.
- [x] 8.2 Refuse a posting that would change a finalized reconciliation.
      Posting names the bank account and date that block the entry. The preview
      does not yet check the reconciled balance.

## 9. Reports and the auditor's export

- [ ] 9.1 Produce the trial balance, Financial Position and Activities by Fund.
      All three are built and tested as working reports, also over gifts that a
      release posted: income of both kinds, a conditional gift, money held only as an
      agent, and fees the donor covered. Without the hard close of 3.1 none of them
      can be more. Refunds are in the figures once Finance releases them. Disputes and
      corrections aren't until 5.1 and 5.3 post them; until then each report counts the
      posted gifts they touch.
- [x] 9.2 Open any figure down to its sources. Every figure of these three that comes
      from entries opens its lines, a line opens its entry, and the entry of a posted
      gift leads to the gift in Contributions. An entry by hand is itself the source,
      with its reason and reference.
- [ ] 9.3 Export a closed year for the auditor, with the same result each time.
      Decide what it shows of a region beside a Fund of one worker.

**The later parts start here.** Groups 10 to 12 each take over once what was booked
by hand and is still owed, and prove that no expense is booked twice.

## 10. Payables and withholding

- [ ] 10.1 Add bills, credits, aging, payments, voids and returns, with refusal of a
      repeated invoice. Approval follows the organization's approval policy. Enter
      each bill still unpaid, from the opening or booked by hand since, as a bill
      against the account in which it stands (6.1 for the opening), and never against
      expense again.
- [ ] 10.2 Add withholding decisions, the tax facts fixed on the day of payment, and
      the yearly export for the tax preparer. For the year in which payables ship, the
      export says from which date it is complete.

## 11. Card clearing and field work (needs Phase 21)

- [ ] 11.1 Clear organization card charges against Phase 21's typed card rows (#1193
      to #1195), and prove the same result whether the statement or the
      approval arrives first. Keep only the control account and the clearing entries
      in the ledger.
- [ ] 11.2 Book approved expenses and reimbursements from the Accounting-Ready Expense
      Handoff (#1097, #1098), never from a Field Account effect. No source contract for
      assessments is accepted yet, so an assessment has no release until one is.

## 12. Outgoing and foreign grants

- [ ] 12.1 Add outgoing grants, U.S.-dollar wires, foreign bills and foreign payees,
      with the screening reference before approval.

## 13. Promises to give

- [ ] 13.1 Add installments, discount and later decreases to the promises that 6.3
      records by hand, until Phase 16 ships. Add no pledge record to the ledger.

## 14. Shared costs, budget and assets

- [ ] 14.1 Allocate shared costs, and prove that any number of runs gives the shares
      of one.
- [ ] 14.2 Add the budget and the asset list, which post nothing.

## 15. The full statements

- [ ] 15.1 Produce Functional Expenses, Cash Flows, the roll-forwards, liquidity and
      the board package.
- [ ] 15.2 Issue a statement from an up-to-date hard close only, and reproduce its
      file and its figures exactly.
- [ ] 15.3 Issue corrected statements again as restated, and keep the originals.

## 16. Mid-year openings, moving books and restore

- [ ] 16.1 Open in mid-year with the balances on that date.
- [ ] 16.2 Correct something that former books booked, once, in the current books.
- [ ] 16.3 Move an entity between Native books and a connected QuickBooks company or
      Xero organization by Phase 20's replacement (#1051) and cutover (#1094 to
      #1096). What was frozen for the old destination finishes there. Move an open
      item only on proof.
- [ ] 16.4 Leave Native books with a closing package that another installation can
      check, and come back with a new opening. Correct a material error in the former
      Native book through the new opening balance.
- [ ] 16.5 Write the entries that exist only in the books, and every opening, close,
      reopening and issued statement, to the platform's record outside the database
      (#2683). Compare the two after a restore, before the books post again.
- [ ] 16.6 Close a workspace that has Native books. The books stay unchanged.

## 17. Agents in the books (needs the agent foundation of Phase 31)

- [ ] 17.1 Open to agents the reading, drafting and preparing that the requirements
      allow, and nothing on the list for people.
- [ ] 17.2 Prove that no agent, with any grant, posts to Native books without a
      person.

## 18. Done when

- [ ] 18.1 First release: a sample entity's year on Native books matches results
      worked out without the posting code, with no difference, from the opening
      through the year end. Nothing is lost or counted twice when a late gift races a
      close, and External and Native books agree on the same facts.
- [ ] 18.2 Each later part ties to its control account to the cent, and activity
      whose source has not shipped is refused.
- [ ] 18.3 All parts: the sample entity's books still match through a mid-year
      opening, an exit and a return.
- [ ] 18.4 QuickBooks Online and Xero deliveries work the same in a tenant where every
      part of the native ledger is absent or refuses access.
- [ ] 18.5 Giving, receipts, field work and care run the same with Native books
      active and with every ledger permission removed.
- [ ] 18.6 Migrations replay on empty and populated databases.
- [ ] 18.7 The finance screens meet WCAG 2.2 AA in every state of the books.
- [ ] 18.8 Strict OpenSpec validation, the delta check and the applicable Core checks
      pass, with results recorded.
