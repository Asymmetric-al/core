# Missions platform with agents: build order on Core's own tickets

- **Status:** a plan, checked against `develop` at `08b950ac84` on 22 December 2026. It replaces every earlier version.
- **Standing:** this plan orders work and names gaps. It never outranks an ADR, an OpenSpec spec, a product requirement or
  a ticket. Where they differ from this page, they are right and this page is corrected.
- **Ticket:** [#3549](https://github.com/Asymmetric-al/core/issues/3549)

## 1. Direction

The owner set the direction on 22 December 2026:

- Build on Core. Extend what works, finish what is started, and build toward what is already specified. Add something new
  only where there is a real gap. No second system for anything Core has.
- An approved expansion is not a conflict. Accepted text may get a small dated amendment where an approved expansion needs
  one, and everything else in it stays.
- Native fund accounting is approved as a third choice beside QuickBooks Online and Xero. Both stay as designed. Each
  organization chooses.
- Bring only real conflicts to the owner: work that would remove a capability, change a product commitment, or bring a
  serious cost nobody intended.

What must not change while this is built:

- One organization never sees another's data.
- Private member care stays hidden from everyone outside it, including the fact that a case exists.
- People can do everything without AI.
- Money records are never rewritten. A change is a new entry.
- Consent is checked at the moment something is sent.
- Anything with an effect outside Core stays behind a switch that a person sets.
- Test and sample data only, until the owner decides that a real organization starts.

Words used below:

- A **Legal Entity** is one organization in law inside a customer's organization on Core, with its own books.
- **Eve** is Asym's internal assistant for its own operators. Customers never use it (ADR-0241).
- The **accounting doorway** is the one page and server entry through which finance reaches accounting (#1041).
- The **release fence** makes sure that one fact goes to one set of books once (#1063).
- **File custody** is taking in, checking, keeping and opening private files (Phase 29).
- A **scripted agent client** is a test program that uses Core as an agent would, with no model behind it.

## 2. What people will be able to do

This is the goal. "Today" comes from reading the source, the migrated database and the tests on 22 December 2026, and not from
ticket states. The suites were not run again for this table.
"Works" means built on `develop`. It does not mean switched on for an organization.

| People can …                                                                  | Today                                                          | Owner in Core                            |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------- |
| **Missionary:** see partners, gifts, tasks and next steps in one workspace    | Works, with open defects                                       | Phase 28: #2069 to #2152                 |
| Write one report and turn it into an update, a newsletter and a thank-you     | Updates work. Newsletters do not exist                         | #2911, #1291; #2112 to #2117; #2127      |
| Photograph a receipt and follow the claim to reimbursement                    | Missing                                                        | Phase 21: #1133 to #1234                 |
| Ask for help in confidence                                                    | Missing                                                        | #2141, then #2899                        |
| **Donor:** give once or monthly, correct or refund, and get the right receipt | Works                                                          | #2681, #695, #698, #700                  |
| Get a receipt that says what they received in return                          | Missing                                                        | #575, #578, #938                         |
| Replace the card for one monthly gift                                         | Works, except when a new invoice opens during the change       | #2685 (done), #812, #1593                |
| Pause, skip or restart a monthly gift                                         | Missing                                                        | #813                                     |
| Ask for a change on any channel and have it done                              | Partly. Support cannot send a reply yet                        | #1656, #1743                             |
| **Staff:** see one true picture of each person                                | Works, with open defects                                       | #2671, #3540, #3547                      |
| Import an old system's records                                                | Works for a first import. Settling a possible match is missing | #2686 (done); #2557, #2561, #2569, #2570 |
| **Carer:** keep notes and cases private, hand a case over, keep files with it | Notes work. Sealed cases, handover and files are missing       | #2899, #2437                             |
| **Finance:** send complete entries to QuickBooks or Xero                      | Missing                                                        | Phase 20: #1041 to #1105                 |
| Keep the books in Core                                                        | Missing. Approved                                              | #3702, accepted in #3551                 |
| Follow each missionary's account and close a support cycle                    | Missing                                                        | Phase 21                                 |
| **Anyone:** hand real work to an agent that acts under their rules            | Missing                                                        | #2310, #2311, #2898, ADR-0240            |
| **Administrator:** switch agents off at once                                  | Missing                                                        | #2898, ADR-0240 section 5                |
| **Asym:** recover one organization without touching the others                | Missing                                                        | #2914, #2683                             |

## 3. What the check against Core changed

Ten readers covered every part of the old plan, and eight more tried to prove them wrong. Most of the plan was already
Core's own product, specified under other names. Some of it had been designed a second time. That second design is gone.

| The old plan had                                                          | Core already has                                                                | Now                                                                                                                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A separate vocabulary package                                             | One command and projection registry (ADR-0240)                                  | Titles, meanings, links and "not the same as" notes are fields of that registry, under #2898. #3550 is closed into it, and PR #3555 closes unmerged |
| Its own agent identity, approvals and limits                              | #2310, #2311, #2896, ADR-0240                                                   | Build those tickets                                                                                                                                 |
| A table of accounting facts for each gift                                 | The posted-gift ledger (#695) and the accounting effect (#1053)                 | Dropped                                                                                                                                             |
| A gift-in-kind table                                                      | #699, #776, #939                                                                | Dropped                                                                                                                                             |
| "What the donor received" on six tables                                   | The deductibility policy (#575), frozen on the receipt (#578)                   | Use those tickets                                                                                                                                   |
| Its own register of books, bank import, card register and change of books | #1041, #1047, #1048, #1051, #1086, #1088, #1094 to #1096, #1193 to #1195, #1199 | Core's ledger is one more kind of accounting destination on the same path                                                                           |
| A file store with its own Staff documents page                            | Phase 29, `add-files-documents`                                                 | The custody part goes to #2437 and lands with its first real use. The page is dropped                                                               |
| Write fences on 248 tables for a restore                                  | Recovery of one organization (#2914)                                            | Its findings go to #2914. The fences are dropped                                                                                                    |
| An outside journal as its own system                                      | Operations (#2683), #2080, #2346, #931                                          | One journal, under #2683, built with the first record that needs it                                                                                 |
| A second care approval, moved care tables, a separate care shell          | #2899 and its accepted boundary                                                 | Build #2899                                                                                                                                         |
| Its own Support reply records, sender and work on reply-time policies     | #553, #554, #897, #1743, #1680                                                  | Extend the one mail gateway in the order of those tickets                                                                                           |
| Its own stages, gates, studies and rule lists                             | The roadmap, the tickets and their acceptance points                            | Removed                                                                                                                                             |

## 4. Approved expansions

These go beyond what Core had accepted. Each is an addition. What stands beside it stays.

### 4.1 Native fund accounting

- **Shape.** Core's ledger is a third kind of Accounting Destination for a Legal Entity, beside QuickBooks Online and Xero.
  It uses the same doorway (#1041), the same compiled accounting effect (#1053) and the same release fence (#1063), without a
  provider plan.
- **What stays.** Every accepted rule for QuickBooks and Xero, with no new condition. Evidence of payouts and bank deposits
  runs for every entity, also for one that keeps no books in Core.
- **Approval.** Core's own policy: one authorized approver by default (#2896). Two people, or an amount above which two are
  needed, is the organization's choice.
- **Records.** ADR-0246 and `add-native-fund-accounting-ledger`, both proposed in PR #3559 (#3551), with a roadmap phase of
  their own.
- **Accepted text that gets a dated amendment.** ADR-0044 (destinations are "provider-native sets of books"), ADR-0090 ("QBO or
  Xero remains authoritative for the books") and the Phase 20 and 21 decision logs ("No Asym-owned general ledger"). Each keeps
  its rule for organizations that choose QuickBooks or Xero. The Phase 20 log leaves room for this: no ledger "unless a later
  decision expressly introduces a bounded contract".
- **First release.** A bookkeeper keeps one U.S. dollar entity's books for a year and closes it: a starter chart; periods with
  soft and hard close; entries that always balance for the entity and for each fund; gifts, refunds, disputes, fees and payouts
  from Core's own records; opening, manual, reversing and imported entries; releases from restriction; bank reconciliation to
  the cent; a trial balance, financial position and activities by fund; and an export for the auditor.
- **Later parts of the same change.** Payables, cards, outgoing and foreign grants, promises, cost allocation, functional
  expenses, cash flows, issued statements, openings in mid-year, leaving and returning, and agents.
- **A limit people must see.** An entity that banks cash and checks cannot close a year in Core until Phase 15 ships (#758).

### 4.2 Agents act on their owner's live rights, and never past them

An agent's rights are its own grants limited by what its owner may do at that moment (`authz.assignment_capabilities`). #2310 builds
that rule and two empty, closed tables. It adds no database role.

An earlier version of this plan gave agents a database role of their own. They get none. An agent outside the app proves itself
with a stored credential, which the database checks on every request (the owner's decision of 25 December 2026, recorded in
ADR-0224). ADR-0225 and ADR-0238 keep their rules: no new role, and no lane with rights of its own.

### 4.3 A donor or missionary confirms what their own agent prepared

ADR-0240 names Mission Control and the agent client as places to confirm. A donor confirms in the donor portal and a missionary
in the missionary workspace. Staff cannot confirm for them. ADR-0240 says so since 25 December 2026.

### 4.4 Entity scope rows

Phase 12 specifies which Legal Entities a staff assignment may reach, and no ticket builds the rows. One new child of #665 does,
before any organization can have a second entity (#1044, #1136). Until then an exact check of organization and entity is enough.

## 5. Order of work

Only real dependencies are listed. Work in different lines runs side by side. Before each slice the builder reads the ticket, the
code and the open pull requests again, because Core moves every day.

### 5.1 First

| Slice                                                                    | Ticket              | Why now                                                                                                                                                    |
| ------------------------------------------------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only a worker reviewed as standard can publish without staff             | #2911, first part   | A safety rule that ADR-0242 puts before the new default                                                                                                    |
| One authorized approver is enough                                        | #2896, steps 2 to 4 | Small, free since PR #3511 merged, and used by finance and agents                                                                                          |
| Void and write-off as their own entries, a fixed order, saved line names | #695, items 1 to 3  | #700, #762 and #1053 wait for it. The accepted purpose of each line (Phase 13) goes back into #695, because it cannot be rebuilt after the first real gift |
| The accounting doorway                                                   | #1041               | Serves QuickBooks, Xero and Core's own books alike                                                                                                         |
| Eve stays with Asym's operators, notices included                        | #2910               | Mostly built                                                                                                                                               |
| Private reads proved, and the anonymous giver kept private               | #3552               | Mostly built. Follows PR #3525 and PR #3527                                                                                                                |
| The accounting decision, narrowed as in 4.1                              | #3551               | Later accounting work reads it                                                                                                                             |

### 5.2 Then, by area

**Missionary workspace**

1. Repairs: #3542, #3535, #2070 (lists and a task saved once), then #3540. #3548: the late-gift alert and the
   filters that can never be right go, and the goal message is reworded.
2. #3534, first part: a person who gave can read updates meant for partners.
3. #2069: record what already landed (ADR-0227) and release the blockers that no longer apply. Then #2147, #2145 and #2141.
4. #2350: an opt-out from one list stays with that list. It comes before the first newsletter.
5. Newsletters: #2112, #2113, #2114, #2115, #2116, #2117, then #2380 and #2381, after the renderer of #878. The present mail
   gateway already does part of what #2112, #2113 and #2117 wait for, so their text and blockers are corrected first.
   A missionary may send without a second person only where the organization publishes after checks and staff reviewed the worker
   as standard. Everyone else waits for staff, and nobody approves their own.

**Giving and receipts**

1. #3569: the server role loses the right to delete permanent money records.
2. #575, then #578: what the donor received, a default for each issuer, and the wording on today's receipt until #961
   replaces that document.
3. #573: the date facts of each contribution.
4. #3547: finance and administrators see the donor of every confirmed monthly gift (PR #3614). Other staff follow the donor export
   rule, gift by gift. Restricted people stay hidden from everyone.
5. #813: skip, pause and resume a monthly gift, then restart a stopped one as a new gift. The Stripe test-mode run comes first.

**Accounting**

1. #1041, then #1042 and #1086, then #1053 with #1052 and #695.
2. QuickBooks (#1047) and Xero (#1048) as specified.
3. Core's own ledger beside them. #1062 and #1063 first get a dated note: a release to Core's own ledger needs #1052, #1053 and
   the release fence, and no provider connection or provider plan. Without it, Core's ledger would wait for a QuickBooks connection.
4. The first release ends with the sample year (#3702, task 18.1). The year needs all of these first: corrected gifts (#1090,
   #1091), processor costs shared by the funds (#1100, because the year changes to them on 1 July), entries by hand that name what
   they are about, promises, late gifts, loans between funds, and the words a donor to a missionary agrees to (#695).

**Field accounts**

1. #1133, cut to its fixtures because the database test runner exists. Then #1134 and #1136.
2. Gifts and reversals change the live balance at once. Closing a cycle locks that period's statement and evidence, and it
   does not hold gifts back (ADR-0090, ADR-0091).
3. An organization with earlier balances needs the opening of ADR-0106 (#1218 to #1222) before it starts. A new organization
   starts from nothing.

**Member care**

1. #2899, criterion 3: care leaves the CRM timeline, together with the smaller care privacy repairs of #2899 and #2677.
2. #2899, criterion 1: say what a care grant opens, show who holds it, and record each grant.
3. #2899, criterion 2: sealed cases with named participants, then handover from Support. Support keeps Core's neutral notice,
   which names nobody.
4. Case files, once the custody part of #2437 is in.

**Support and mail**

1. #553 without care, then #554, then #897, then #1743.
2. Then #1806, #1835 and #1668: an administrator sets up addresses, named inboxes and who covers them. These wait for #1743 on
   purpose. A setup screen before it would need the placeholder addresses the accepted text forbids, and staff could write
   replies that never leave Core.
3. Every sender goes through the one gateway. There is no second queue.

**Files and imports**

1. #2347: the shared reader for contact files. #3544: churches and businesses keep their type on import.
2. #2545 and #2546, then #2557, #2561, #2569 and #2570 to settle possible matches.
3. #2437: private file custody, in the same series as its first real use. A kept file is never deleted by hand, each opening is
   recorded, and screens say "type checked, not scanned" until a scanner exists (task 2.3 of `add-files-documents`).

**Agents**

1. #2310 as changed by its spec r2: the live ceiling comes from `authz.assignment_capabilities`, the audit row can name the agent
   and its owner, and #2282 and #2288 no longer block it. Agents owned by staff come first, because donors and missionaries hold
   almost no capabilities of their own yet. Code starts when the ticket is marked `Ready`.
2. #2259 after a short spec: a right that ends while work waits stops the work. #2311 waits for its own blockers (#2683, #2284,
   #2285, #2294, #2297, #666) and a new spec.
3. #2898 in slices: the registry with its first real commands, then the MCP endpoint, the `asym` command line, limits and the
   console. An action opens to agents only after people can do it. Care and Support stay closed to agents until ADR-0240's
   clearance is met and somebody opens them on purpose.
4. A second MCP client and one run with a real model are acceptance points on #2898.

**Operations**

1. #2683: a restore rehearsal in CI with Core's real schema, then a second copy of stored files. Containers only.
2. One outside journal under #2683, built with its first consumer: disposal (#2080, #931) or sealed care. #2080 and #2346 change to
   an outside store, because a private bucket shares the database's own object list and goes back with it.
3. #2914: recovery of one organization. A donor's stop is always accepted, also during a recovery.
4. Fair turns between organizations: PR #3573 now, the limits of #2914 and #678 later.

### 5.3 What does not wait

The restore work, the journal, the file store and the entity scope rows hold back only the slices that name them.

## 6. How to know it works

A sample organization is loaded into a database marked `disposable` (ADR-0226), under #2682. Each story below runs once with people
only and once with a scripted agent client where agents are allowed. Both runs must end in the same facts. The amounts are worked
out by hand first and are never changed to fit the code.

| Story                                                                                                                          | What must be seen                                                                                                                                                                                                                                                                                                                                                                                                       | Tickets             |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **A renewal arrives twice.** 73.19 a month to one missionary, and Stripe reports it twice                                      | One gift, one receipt, one line in the missionary's view. With books, one entry. Without books, everything else still works                                                                                                                                                                                                                                                                                             | #2685, #1053        |
| **A refund succeeds and the reply is lost.** 60.00 + 40.00. The 60.00 line is moved to another purpose. Then 30.00 is refunded | One refund at Stripe. The lines read 42.00 and 28.00. Staff, donor, receipt and books all say 70.00. Until Stripe answers, the refund reads as not yet known, and only 70.00 is free. When the refund comes a month later, the first month shows the move (nothing left at the old purpose, 60.00 at the new one, 40.00 beside it) and the second shows one refund of 18.00 and 12.00. Each figure opens to those lines | #2681, #700, #1091  |
| **One card is replaced.** Two monthly gifts share a card, and the donor changes one                                            | The other gift, its date and its card do not move. Nothing is charged twice                                                                                                                                                                                                                                                                                                                                             | #2685, #812, #1593  |
| **A dispute is lost, then won.** 100.00 with 1.00 of covered fee                                                               | The loss takes back each line once. The win returns each line once. The old notice changes nothing                                                                                                                                                                                                                                                                                                                      | #698                |
| **A banquet seat.** 275.37 with a seat worth 30.12                                                                             | The receipt shows 275.37, the seat, 30.12 and 245.25. A gift nobody has answered for never says "nothing was given"                                                                                                                                                                                                                                                                                                     | #575, #578          |
| **A sealed conversation.** Staff hand a Support conversation to care                                                           | Carers on the case can open it. For everyone else a sealed case and a case that never existed look the same: lists, counts, search, exports and errors                                                                                                                                                                                                                                                                  | #2899               |
| **Two messages ask for one correction**                                                                                        | It happens once, for the right gift, and only the verified donor gets the receipt                                                                                                                                                                                                                                                                                                                                       | #1656, #1743        |
| **One report, three uses.** One of two supporters leaves the list before the send                                              | The update appears only after its checks or its review. One newsletter goes out. The one who left gets none                                                                                                                                                                                                                                                                                                             | #2911, #2117        |
| **An expense.** A receipt for 137.42 that the software reads as 173.42                                                         | Nothing counts until the claimant confirms, and a reading that arrives later changes nothing. Nobody approves their own claim. One amount owed, one payment. What the organization's own card paid is never owed to the claimant                                                                                                                                                                                        | #1184 to #1214      |
| **Two payouts and a month end**                                                                                                | Each fund's share ties to the bank. One unexplained cent stops the final reconciliation. A month may still close on an exception with a reason. The year may not, unless the confirmed policy allows it                                                                                                                                                                                                                 | #1080, #1086, #3702 |
| **Two requests for the same restricted money.** 800.00, a release of 500.00 and a transfer of 400.00 at once                   | One succeeds. Never more than 800.00 in all                                                                                                                                                                                                                                                                                                                                                                             | #3702               |
| **An organization changes its books**                                                                                          | Nothing is counted twice and nothing is lost. QuickBooks and Xero users can do it too                                                                                                                                                                                                                                                                                                                                   | #1051, #1094        |
| **A right ends while an agent's work waits**                                                                                   | The work stops with no effect. The person's record stays                                                                                                                                                                                                                                                                                                                                                                | #2310, #2311        |
| **A busy neighbour.** One organization imports, exports and sends a great deal                                                 | The other works at its usual speed and sees nothing                                                                                                                                                                                                                                                                                                                                                                     | #3573, #2914        |
| **An organization leaves, then a backup is restored**                                                                          | It stays closed. Its donors' stops stay in force. The others lose nothing                                                                                                                                                                                                                                                                                                                                               | #2914, #2683        |
| **An old export is imported twice.** One row could be either of two people                                                     | A person decides. No duplicate person or gift, no receipt and no email                                                                                                                                                                                                                                                                                                                                                  | #2557, #2569        |

Worked accounting examples live with the ledger change (#3702).

## 7. Later

These have a place in the roadmap and are not part of this order: a paid seat at an event (Phase 37), cash and check gifts
(Phase 15), the deeper donor dashboard (Phase 25), generated documents (Phase 18), and Asym's own billing (Phase 45). Shared
meaning for other kinds of nonprofit is not planned.

Running Core on an organization's own servers: the license already allows it. A supported installation, with a guide, upgrades and
help, is not planned yet and has no phase (owner, 23 December 2026).

## 8. Questions for the owner

The owner answered the seven earlier questions on 23 December 2026, on the condition that each answer agrees with the accepted text and
the tickets. The answers are in 5.2 and 7 and on the tickets (#2310, #2259, #2117, #2112, #2121, #813, #3547, #3548, #2898). Three points
are left. None of them holds up other work.

| Question                                                                                    | Why it is open                                                                                                                                   | Until it is answered                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Who releases #2310?                                                                         | Its text says building starts only after Blake marks it `Ready`                                                                                  | No agent code                                             |
| May an organization without a verified domain use an address on a Core name for its agents? | The platform-surfaces contract and ADR-0240 put agent and API access on the organization's own domain only. A Core address changes accepted text | Agents connect on the organization's verified domain only |
| Should asym.app say what self-hosting includes today?                                       | The site offers self-hosting, and Core has no installation guide, upgrades or support for it                                                     | The site stays as it is                                   |
