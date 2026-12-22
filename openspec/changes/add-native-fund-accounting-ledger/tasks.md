# Tasks

Nothing here is built. The order follows what each part needs. Every group is
test-first: write the failing test, then the code. Each group ships its commands
together with the finance screens that use them.

Groups 1 and 3 belong to Phase 20. They are built and ticked in
`add-accounting-exports-reconciliation`, and listed here because the later groups
need them.

## 1. One release path (Phase 20)

- [ ] 1.1 Confirm that every posted gift, refund and correction becomes one
      unchangeable accounting release with one claim on its source fact, posted
      gifts first.
- [ ] 1.2 Confirm that a second arrival of the same fact books nothing, and that two
      corrections of one release cannot both succeed.

## 2. The choice of books (needs 1, comes before any delivery)

- [ ] 2.1 Record, for each Legal Entity, which books it uses and who writes each
      kind of fact. Every existing entity starts as Not managed in Core.
- [ ] 2.2 Make the migration stop, changing nothing, when a destination, a writer or
      a release already exists. Prove it on an empty and on a populated database.
- [ ] 2.3 Add the approved change of books: hold new releases, give every open item a
      named outcome, move an item only on proof, refuse old work afterwards.
- [ ] 2.4 Race approving a change against abandoning it, in both orders.
- [ ] 2.5 Run the giving, receipt, Field Account, CRM and portal journeys with every
      accounting permission removed, and prove that a planted dependency fails.
- [ ] 2.6 Record the terms a donor accepts for a gift toward a worker, for every
      entity.
- [ ] 2.7 Record changes of books and of writer outside the database. After a
      restore, compare that record with every Legal Entity, also one restored as
      Not managed.
- [ ] 2.8 Let an entity enter External books going forward only. Prove that nothing
      posted before the change began is released to them, except a frozen set proved
      unposted that staff choose to backfill (ADR-0058), and that a gift posted during
      the change is released once, unless another writer owns or has booked it.
- [ ] 2.9 Change the writer of one kind of fact. Prove that every occurrence stays with
      one writer. A duplicate from the former writer is refused in Native books, and
      handled as ADR-0058 says in External books.

## 3. External books (Phase 20, needs 2)

- [ ] 3.1 Confirm that a release delivered to QuickBooks Online and one to Xero each
      read back exactly, in a tenant where every part of the native ledger is absent
      or refuses access.
- [ ] 3.2 Confirm that an unknown outcome is settled by reading back and never by
      sending again, and that an import package is a complete alternative.
- [ ] 3.3 Keep the first live connection off until the record of books and
      writers and the outside record work in production, and a restore there has
      been proved to keep money records.

## 4. The ledger itself (needs 2)

- [ ] 4.1 Add the chart of accounts with account roles, the fiscal calendar and the
      books' use of Giving's Funds.
- [ ] 4.2 Add manual, reversing and opening entries, with previews and approvals.
- [ ] 4.3 Post releases from group 1, each line with its Fund, and compare the
      result with the External effect of the same fact. Hold a release that a rule
      stops, and show Finance the reason.
- [ ] 4.4 Make the database refuse an entry that is unbalanced, unbalanced within a
      Fund, or changed after posting.
- [ ] 4.5 Add shadow books and prove that they never deliver, issue, feed a balance
      or count as a booking.

## 5. Donor restrictions

- [ ] 5.1 Add donor terms, releases from restriction, transfers, board designations
      and authorized loans between Funds.
- [ ] 5.2 Test a limit on the entry's own date and on every later date, and race a
      release against a transfer and two releases against one expense.
- [ ] 5.3 Refuse the accounting of a gift whose policy is missing, without holding the
      gift, its receipt or the missionary's balance.

## 6. Close (needs 4 and 5)

- [ ] 6.1 Add soft close, hard close, late facts, reopen and year end.
- [ ] 6.2 Refuse a hard close for each reason in the requirements, with one test for
      each reason.
- [ ] 6.3 Race a late gift against a close, in both orders, with nothing lost or
      counted twice.
- [ ] 6.4 Open any figure down to its sources.
- [ ] 6.5 Record the entries that exist only in the books, and every opening,
      close and reopening, outside the database. Refuse a hard close until they
      are there.
- [ ] 6.6 Refuse to hard close the last period of a year while a bank or card
      account is unexplained, also when an earlier month closed on an accepted
      exception.

## 7. Bank and cards

- [ ] 7.1 Add bank registers, statement import, proposed matches and exact
      reconciliation.
- [ ] 7.2 Add the organization card register, and prove the same result whether the
      statement or the approval arrives first.
- [ ] 7.3 Refuse a posting that would change a finalized reconciliation.

## 8. Giving's cash (needs 7)

- [ ] 8.1 Book gifts and fees by Fund, refunds, processor payouts and disputes.
      Test a dispute after a partial refund, one over part of a gift, and one won
      after it was lost.
- [ ] 8.2 Share a payout that names no gifts, and move the exact rest when a payout
      sweeps everything.
- [ ] 8.3 Keep deposits of cash and checks refused until Phase 15 ships them.

## 9. Payables and grants (payments need 7)

- [ ] 9.1 Add bills, credits, aging, payments, voids and returns, with approval by
      amount and refusal of a repeated invoice.
- [ ] 9.2 Add outgoing grants, U.S.-dollar wires, foreign bills and foreign payees,
      with the screening reference before approval.
- [ ] 9.3 Add withholding decisions and the tax facts fixed on the day of payment.

## 10. Other activity

- [ ] 10.1 Book Field Account expenses and assessments. Needs Phase 21.
- [ ] 10.2 Import payroll and other journals once each, with reversing accruals. Race
      an import against a release that books the same fact, in both orders.
- [ ] 10.3 Allocate shared costs, and prove that any number of runs gives the shares
      of one.
- [ ] 10.4 Record promises to give, the asset list and the budget.

## 11. Statements (needs 6 to 10 for each kind of activity the books hold)

- [ ] 11.1 Produce Financial Position, Activities, Functional Expenses, Cash Flows,
      the roll-forwards, liquidity and the board package.
- [ ] 11.2 Issue a statement from an up-to-date hard close only, and reproduce its
      file and its figures exactly. Record each issued statement outside the
      database.
- [ ] 11.3 Explain any figure from its cited sources, and export for auditors and the
      tax preparer.

## 12. Openings, activation, exits and restore (needs 11)

- [ ] 12.1 Open at the start of a year and in mid-year, for an entity with existing
      books, for one that has gifts in Core and never kept books, and for one
      starting from nothing. Refuse an opening before a rehearsed close.
- [ ] 12.2 Activate one entity and prove that its neighbour is untouched.
- [ ] 12.3 Book once each: a payout that spans the opening, a refund of an earlier
      gift, a gift staged before and approved after, and a correction of something
      the former books booked.
- [ ] 12.4 Leave Native books with a closing package that another installation
      can check, and come back with a new opening. Correct an error in the
      former Native book through the new opening balance.
- [ ] 12.5 Check restored books against their sources and the outside record
      before they are used again. Prove that an entry, opening, close,
      reopening or issued statement that only the outside record holds is
      noticed, and that External releases wait after a restore that lost work.
      Needs the outside record and proof that money records survive a restore.
- [ ] 12.6 Close a workspace that has Native books. The books stay unchanged.

## 13. Agents in the books (needs the agent foundation of Phase 31)

- [ ] 13.1 Open to agents the reading, drafting and preparing that the requirements
      allow, and nothing on the list for people.
- [ ] 13.2 Prove that no agent, with any grant, posts to the books or sends an
      External release without a person.

## 14. Done when

- [ ] 14.1 Posting and close: on shadow books gifts post, a month and a year close, and
      nothing is lost or counted twice when a late gift races the close. Changing the
      writer of a kind of fact refuses the duplicate. External and Native books agree
      on the same facts (groups 1, 2, 4 to 6).
- [ ] 14.2 Everyday finance: each part ties to its control account to the cent, and
      activity whose source has not shipped is refused (groups 7 to 10).
- [ ] 14.3 Statements and boundaries: the sample entity's books match results worked
      out without the posting code, with no difference, through opening, three
      months, year end, exit and return (groups 11 and 12).
- [ ] 14.4 External books pass group 3 with the native ledger absent.
- [ ] 14.5 One sample entity goes live by each of the two ways in.
- [ ] 14.6 Giving, receipts, field work and care run the same with Native books
      active and with every ledger permission removed.
- [ ] 14.7 A restore rehearsal brings the books back whole, beside a working database
      and into a new one.
- [ ] 14.8 Migrations replay on empty and populated databases, and the rollback steps
      of the design are exercised before activation.
- [ ] 14.9 The finance screens meet WCAG 2.2 AA in every books state.
- [ ] 14.10 Strict OpenSpec validation, the delta check and the applicable Core checks
      pass, with results recorded.

## 15. Before a first real entity (people, not code)

- [ ] 15.1 The entity's CPA has settled the open points in ADR-0246 and confirmed the
      rules on due releases and open disputes.
- [ ] 15.2 An independent nonprofit CPA has checked the cited accounting standards at
      their source, and that CPA's own reference books match with no difference.
- [ ] 15.3 The restore rehearsal passes on that installation's production
      configuration, within the time and the loss of data that Finance accepts.
- [ ] 15.4 The owner has decided whether one live External connection must come first.
- [ ] 15.5 The entity is ready: a signed opening, a rehearsal of one full close,
      a walkthrough of one redacted month, its policy on foreign items, a decision
      on deposits of cash and checks until Phase 15 ships, its own payroll and bank
      files imported, and counsel's answers on records and tax facts.
