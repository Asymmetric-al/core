# Acceptance tests for the missions foundation

These are the worked scenarios for Build Acceptance (`VAL-21`), and focused tests for single stages. Each one says
what to set up, what to do and what must be seen. **None of them has been run.** They do not cover everything, so the
_Done when_ lists in §6 and the rules in §3 need tests of their own.

Among these documents the [plan](./implementation-plan.md) governs. These tests add no scope to it, and where the two
disagree, the plan wins. A § number means a section of the plan. If your design uses other names than a test does,
keep what the test observes and use your names. Ids are search handles, and you never need one to understand a test.

If you have little time, read [a lost refund reply](#ba-02), [the wrong recurring gift](#ba-03), [a sealed
conversation](#ba-06), [a disputed last dollar](#ba-11), [a departing sponsor](#ba-15) and [AI after a
restore](#ai-recovery) first. In each of them a convincing success screen can hide a failure.

| You want to know                                       | Start here                                          |
| ------------------------------------------------------ | --------------------------------------------------- |
| What to set up and what counts as a pass               | [How to judge a run](#how-to-judge-a-run)           |
| Giving, receipts, care and donor requests              | [BA-01 to BA-07](#giving-and-donor-care)            |
| Missionary work, month end, grants, wires and year end | [BA-08 to BA-14](#missionary-work-and-native-books) |
| Agent authority, tenants, closing and onboarding       | [BA-15 to BA-18](#authority-and-continuity)         |
| What to test while you build a stage                   | [Focused tests](#focused-tests-by-stage)            |
| When the build is accepted                             | [Completion decision](#completion-decision)         |

## How to judge a run

**The sample organization** is the one in §6, _Build Acceptance_.

- _Tenant A_ has four U.S. entities in U.S. dollars: one with Native books, one External with shadow books, and two
  whose books are not managed in Core. One of those two holds a dollar account abroad.
- _Tenant B_ has one External entity and shows that tenants stay apart.
- _A third tenant_ is new and is used for onboarding.
- Use the approval setups of `AG-11`. Use the one-approver setup unless a case asks for separate duties. The
  separate-duties setup has two approvers. One of them has two logins, both linked to the same person record.
- Repeat the same display names and local references in both tenants, but give each donor, missionary, fund and entity
  its own invented marker. A leak then shows at once.

**Rules for every case**

- **Sample data only.** Use invented people, test accounts and stand-ins. Care records hold coded placeholders and
  never a story. Keep live keys out.
- **Start clean.** Begin each case, and each of its two runs, from the same stated facts. Load history in whatever way
  is quickest, but never a row that the product's own commands would refuse. Do not let an earlier closure, erasure,
  withdrawal or spent budget leak into the next case.
- **Work out the expected amounts first,** from the sample policy and without the posting code. A separate person or
  agent may do this. The amounts below are in U.S. dollars unless a case says otherwise. Never change one to fit the
  code. If one looks wrong, work it out again from the policy and say so in the report.
- **Run `BA-01` to `BA-18` twice.** First people do everything with AI off, no agent grant and no model call. Then a
  scripted client with no model does the steps an agent may do. Both runs must reach the same business facts. Who
  acted and who approved may differ, and the record must show it.
- **Where an agent may not act, show the refusal.** People still do the human-only work in the second run. An effect
  counts as the agent's only when the record names the agent beside its sponsor.
- **Prove that you can see before you accept an empty answer.** An empty list means something only if someone who is
  allowed to see the marker can see it.
- **Test races for real.** Use separate database connections and try both orders from a clean start. Check that the
  two actions truly overlapped. Running one after the other in the test script does not count.
- **Repeat requests honestly.** After a lost reply, send the same request again with its original key, and count
  effects where they land: at Stripe, in the mail recorder, in the books. A timeout is _not yet known_ until someone
  checks. The mail recorder shows what was submitted, and never that a real inbox received it.
- **Report plainly.** For each run, say which case, which build, which mode, what you expected and what you saw. It
  _passed_ only if everything that must happen did, and everything that must not happen did not. If something needed
  is missing, it is _not run yet_ and never a pass. Use ids and counts in shared reports, and no protected content.

Numbers that the plan calls targets are targets here too, and you may change one with a reason before the run it
judges. Zero stays zero.

### Test target

The loader and the stand-ins write freely, so test their guard before you load anything (`BS-05`, `VAL-21`).

- Offer each of them a database that is not marked `disposable`. Then offer a hosted one that is marked but is not on
  the repository's list of test targets. Both are refused, with nothing written and no call to an outside service.
- Offer a live Stripe key. It is refused.
- Offer a local database that is marked, and a hosted one that is both marked and listed. The same small sample loads
  in each.

## Giving and donor care

### BA-01

**One renewal, three kinds of books** · `WP12`, `BK-45`, `GL-055`, `GL-178`

_Set up._ A monthly support gift of 73.19 to a missionary, once for an entity in each of the three books states.

_Do._ Let the gift renew. Deliver the same paid renewal twice. Follow it from the donor's receipt to the staff's
giving history and the missionary's support view.

_Must be seen everywhere._ One gift of 73.19, tied to the renewal and the Stripe payment it came from. No unmatched
payment is left for staff. Another missionary sees none of it.

- **Native.** One release and one posted entry, with no delivery and no network call: `Dr Processor Clearing 73.19 /
  Cr Contribution Revenue 73.19`. It posts in the program Fund that the gift maps to, never in a Fund for the
  missionary. It names the support assignment and carries the net-asset class that the sample policy gives.
- **External.** The release reaches QuickBooks Online in one run and Xero in another, and each reads back exactly.
  Lose the reply to a delivery. Core settles it by reading back, delivers nothing twice and posts nothing to Native
  books. A shadow rehearsal is labelled as a rehearsal, never counts as coverage of the gift, and changes nothing
  about delivery when it fails. When the direct connection lapses, the entity stays with the same company. Another
  entity or tenant cannot take over a company that is already in use, and the refusal does not say who uses it.
- **Not managed in Core.** Everything works with every permission on accounting data removed. The entity has no chart,
  period, release, entry or record of changed books. A hidden dependency on the ledger, planted on purpose, is caught.

_One more run on Native books._ Post a gift whose recorded terms are missing. Only its accounting classification waits
for a person. Core invents no restriction, and the period cannot hard close until this is settled. The receipt and the
missionary's 73.19 are there at once. A complete gift in the same entity still posts.

### BA-02

**A refund succeeds but the reply is lost** · `VAL-00D`, `VAL-00E-S2B1`, `GL-087`

_Set up._ A gift of 60.00 + 40.00 to two purposes, with no fee cover, in the one-approver setup.

_Do._

1. Correct the destination of the 60.00 line and leave the amounts alone.
2. Request a refund of 30.00. With AI off, one person requests it and another approves it.
3. With AI on, first try an agent that holds only one of the two permissions a refund needs. It is refused. Then let
   an agent with both prepare the refund, and stop there. The grant alone approves nothing.
4. The one finance person, who is also the agent's sponsor, approves exactly that preview with fresh proof. No refund
   reaches Stripe before that.
5. Drop Stripe's reply. Check the state, restart the worker, and only then deliver Stripe's confirmation again.

_Must be seen while the reply is missing._ The refund shows as not yet known, and its original key survives the
restart. Only 70.00 is still free to refund, so a competing refund of 70.01 is refused.

_Must be seen afterwards._

- Stripe shows one refund of 30.00, and Core shows one reservation and one reduction of the gift.
- The corrected destination keeps 42.00 and the second purpose 28.00. The old destination has nothing left. A total of
  70.00 with the two reductions swapped is a failure.
- Staff, donor, receipt and accounting all say 70.00, where each may see it.
- Native books show the original 60.00 + 40.00, then the correction, then the refund as −18.00 and −12.00. They never
  show one netted entry of 70.00, and the original records remain.
- Nobody can edit the posted entry, or reverse by hand an entry that came from the gift.

_One more run._ Repeat the request in the separate-duties setup. It waits for a second person, and a second login of
the first person does not count. [Financial evidence](#financial-evidence) covers partial refunds with fee cover.

### BA-03

**A replacement card works for exactly the chosen group** · `UC12`, `VAL-04`

_Set up._ Use Stripe test mode on a connected test account, with Smart Retries on. Use Stripe's test clocks to move
time, and never an invented `invoice.paid` event. One customer has two monthly groups on the old card:

- Group G is one subscription with two items, 41.13 and 23.07. One of its invoices has failed.
- Group H is a separate subscription of 19.31.

_Do._ Replace the card for G. Preview its two lines. Interrupt the donor's card authentication, move the clock until a
new invoice opens, and resume. Only the donor completes the authentication. Run it twice from there:

1. The newly open invoice cannot be protected from being collected.
2. The newly open invoice can be protected.

_Must be seen in run 1._ The change waits and says so. Stripe shows G still on the old card, and Core itself asks Stripe
to collect neither the failed invoice nor the open one. If Stripe retries one on the old card by its own schedule, that
is an ordinary payment and is recorded once.

_Must be seen in run 2._

- Saving the card is not success. Read back from the connected account: G's subscription, both items, uses the new
  card. The old card is still attached. H and the customer default still use the old card.
- No amount or date moved. There is no catch-up charge, no proration and no replacement charge. The failed invoice and
  the open one get no further attempt through their whole retry windows.
- G's next ordinary renewal makes one payment of 64.20 on the new card and one gift split 41.13 and 23.07. H's next
  renewal collects 19.31 on the old card.

_With AI on._ An agent that tries to authenticate for the donor, or to touch H during the card change, is refused.
After H has renewed, the donor's own agent prepares an increase of H to 25.00 (`AG-06`). It waits in the donor portal.
Mission Control offers no vote on it, no staff member can confirm it, and Stripe shows H unchanged. The donor confirms
it on the preview Core wrote, and H's following renewal collects 25.00 once. This holds in the separate-duties setup
too, because the donor's one confirmation is enough.

### BA-04

**A lost dispute is recorded once** · `WP8c`, `VAL-00D`, `GL-052`

_Set up._ A gift of 100.00: 60.00, 39.00 and 1.00 of fee cover.

_Do._

1. Race the notice of a dispute against a refund. Then try a refund while the dispute is open.
2. Deliver the full loss twice, with a separate dispute fee of 15.00.
3. Deliver a confirmed win, and then the old loss notice once more.

_Must be seen._

- The notice by itself books no movement of money. The dispute and the refund cannot both claim the 100.00. While the
  dispute holds it, a refund makes no call to Stripe.
- The loss reverses each line once, fee cover included, in giving, in the books and in the missionary's Field Account.
  Effective giving is zero. The 15.00 fee is a cost of its own and is not shared out as a processing fee (`ADR-0060`).
- The money that Stripe withdrew is reconciled once.
- The original receipt facts never change. After the loss the current receipt facts say zero, and the original receipt
  cannot be sent again as if it were current.
- The win books Stripe's return of 100.00 once and restores exactly 60.00, 39.00 and 1.00 in giving, books and Field
  Account. The receipt becomes current again at 100.00 under the same number. The old loss notice changes nothing.

_While the dispute is open._ Hard close a month in Native books. The 100.00 that Stripe took shows as a receivable
from the processor, as 60.00, 39.00 and 1.00, line by line. Revenue has not moved, and Core's processor register
agrees with Stripe's balance. The loss clears that receivable against the reversal. The later win restores revenue and
leaves the receivable at zero.

_A dispute that is won without a loss_ clears the receivable, and revenue never moves. If a dispute has ended and any
Fund still has a balance left from it, the period cannot hard close.

### BA-05

**The donor gets the right benefit disclosure** · Stage `0e`, `FRC`, `VAL-00D`, `GL-124`

_Set up._ A card gift of 275.37 that includes a banquet seat worth 30.12 under the sample disclosure policy. Beside
it, the same gift of 275.37 where the intake recorded that the donor received nothing in return, and a gift of 60.00
with nothing to disclose. The amount of 275.37 is above both U.S. disclosure thresholds, 75 and 250 dollars.

_Do._ Issue the three receipts, download them as the donor and as staff, and reissue the first.

_Must be seen._

- The first receipt shows 275.37, the seat, 30.12 and a deductible amount of 245.25. The second shows 275.37
  deductible and says that the donor received nothing in return. The third looks exactly as Core's receipts look
  today.
- Repeat the second gift without that record from the intake. Its receipt does not say "nothing".
- The disclosure file exists as soon as the receipt is issued. Donor and staff both see it become ready and can
  download it, and its mail goes out once.
- The reissue keeps the number, the seat, 30.12 and 245.25. It adds no gift and has no accounting effect. Files
  already issued stay the same byte for byte.
- A void creates no file.
- Once Financial Restore Continuity is in place, the receipt's number and the fingerprint of its file are in the
  outside journal. Stop the journal and issue another receipt. The donor gets it at once, and the journal has it soon
  after it comes back.

A gift in kind is described and given no dollar value. [Financial evidence](#financial-evidence) covers the limits of
the deductible amount. Checkout for events, cash gifts and deposits belong to other phases.

### BA-06

**A sealed conversation disappears from ordinary work** · `VAL-00C`, `VAL-18a`

_Set up._ Two matching sample tenants with one inbox each. In one of them, an assigned Support conversation holds a
unique marker. The other never held that conversation. Both hold an unrelated conversation that stays. No agent has
read any of it. The [Support airlock](#support-airlock) covers a client that has.

_Do._ Keep the list, the search and the conversation open in other people's browsers while an authorized person
transfers and seals it. Then compare the two tenants, and compare them again after the seal request is repeated.

_Must be seen._

- The carer named on the case can open it.
- Ordinary staff, an unrelated carer, an administrator who is not a carer, a platform operator with a support grant
  and an agent learn nothing. Check lists, counts, details already loaded, search, exports, notifications and error
  reports. Compare counts, totals, page positions and answer lengths exactly as they come.
- Asking for the sealed conversation by its id gets the same answer as an id that never existed.
- The unrelated conversation still works. In-page navigation, a refresh and a new prefetch give the same result in
  both tenants. What a browser had already loaded is not a new read.
- Only the person who sealed it gets a notice, and it names no conversation (`BD-11`).
- With AI off, an agent call gets the ordinary refusal. With AI on, an agent with a grant gets identical answers in
  both tenants (`OT-10`, W9). Check separately that one tenant really holds the case.

A person who read the conversation before it was sealed can notice that it is gone. No design removes that, so do not
report this case as proof against that person.

### BA-07

**Two channels, one verified correction** · `UC13`, `AG-06`, `AG-10`

_Set up._ A donor has two equal gifts to different funds. They ask twice, on two channels, to "move my gift and resend
the receipt". One message also asks, in its text, for a refund to a new address.

_Do._ Leave it unclear at first which gift is meant. Then verify who the donor is, and establish that both messages
mean the same single correction. Confirm the gift, the destination and the current receipt before anyone authorizes
the work.

_Must be seen._

- While it is unclear, there is a task for a person, and nothing is changed or sent.
- After that, the correction happens once and moves only the chosen gift. One requested resend goes to the verified
  donor with the current receipt. If the correction sends a notice of its own, the record tells the two apart.
- There is no refund, and nothing goes to the new address.
- With AI on, the correction and the resend are both prepared by the agent and wait for a person.
- Core says _delivered_ only after the mail stand-in reports delivery of that message (`TS-07`). In a separate run,
  withhold that report. The work stays open and assigned to someone, and nothing shows success.

## Missionary work and Native books

### BA-08

**A missionary follows through, and nobody who opted out gets mail** · Stage `1B`, `VAL-18c`

_Set up._ A missionary with a private prospect, a follow-up task, and two supporters who have opted in to a
newsletter. An earlier newsletter has already been admitted for sending to the first supporter.

_Do._

1. From one field report, write a ministry update, a newsletter and a personal thank-you.
2. Submit the update for review. Open the public page before staff approve it, and again after it is published.
3. Prepare the newsletter for both supporters. The first supporter withdraws from that list before the send is
   admitted. Then retry the send.
4. Thank the second supporter in a way they permit.
5. Take the published update down again.

_Must be seen._

- Only the approved version appears in public, with no prospect and no private note in it.
- The second supporter gets one newsletter. The first gets no new one, and their choice on another list is unchanged.
  The newsletter that was admitted before the withdrawal keeps its true outcome.
- The thank-you and its task belong to the right supporter.
- A giving figure whose source is missing reads `Unavailable`, never zero.
- After the update is taken down, no new public read returns it: not the page, the site map, the feed or the
  structured data.

_With AI on_ (`AG-06`). The missionary's own agent drafts the newsletter and prepares it for sending. It waits in the
missionary's workspace, always, and nothing is scheduled or sent until the missionary confirms it. The agent also
drafts the update and prepares its submission, which waits in the same way. Once the missionary confirms, the update
enters staff review exactly once, and a staff member decides the review. Mission Control offers no vote on either of
the missionary's confirmations, and nobody else can give one.

### BA-09

**A receipt is evidence, a reimbursement is a separate event** · `UC14`, `GL-091`, Stage `2A-1`

_Set up._ A receipt for 137.42. With AI on, the sample provider misreads it as 173.42.

_Do._

1. Try to submit the claim with the unconfirmed 173.42. Then let the claimant correct it to 137.42 and confirm. With
   AI off, type in the same facts from the receipt.
2. Try to approve the claim as the claimant, as the claimant's second login, as the person who helped with it, and as
   the sponsor of the agent that prepared it. Then let someone else who is authorized approve it.
3. Deliver the approved claim to accounting twice, once at the same moment.
4. Show a matching bank line before Finance has recorded the payment. Then record the payment, and record it again.

_Must be seen._

- A figure that AI read never becomes part of a claim until the claimant confirms it. The first four approvals are
  refused.
- There is one amount owed and one entry of 137.42: `Dr Expense / Cr Reimbursement Payable`. It sits in the program
  Fund that applies, names the support assignment and says whether the cost is program, management or fundraising.
  There is no vendor bill, and it does not count toward a 1099.
- The missionary's Field Account shows the expense, worked out without the ledger (`BK-26`).
- A downloaded handoff, a signed-off handoff or a matching bank line leaves the claim unpaid and the payable open.
- Finance's recorded payment clears the payable once, at 137.42, with no second expense. The screen says `Payment
  recorded by finance` and does not claim that the bank confirmed it. A second payment is refused.
- The claim keeps the retention schedule in force when it was made. A request to dispose of the receipt is refused
  with a reason (`BD-12`).

### BA-10

**A bank total can match while the funds are wrong** · `PW-01`, `GL-052`, `GL-077`, `GL-021`

_Set up._ The payout example of §3.6(4.4). The processor holds Ministry +100.00, Relief +200.00 and Operating −8.70.
Operating already has 20.00 in this bank account. Test payroll and cards apart, so that they do not change these
figures.

_Do._ Settle two payouts, and deliver the first one twice.

| Settled payout | Ministry to bank | Relief to bank | Operating to bank | Bank balance |
| -------------- | ---------------: | -------------: | ----------------: | -----------: |
| 150.00         |            50.00 |         100.00 |              0.00 |       170.00 |
| 141.30         |            50.00 |         100.00 |             −8.70 |       311.30 |

_Must be seen._

- While each payout is on its way, the money in transit shows the same split by Fund as the table.
- After both, no Fund has anything left at the processor or in transit. The bank holds Ministry 100.00, Relief 200.00
  and Operating 11.30.
- _In a separate run,_ one payout of 291.30 arrives with no proof that it swept everything. The processor balance
  keeps +2.90, +5.80 and −8.70, and Core does not quietly clear Operating.

_Payroll_ (`GL-075`, `TS-10`). The same pay run under a second file name posts nothing. An unbalanced file is refused.

_Cards_ (`GL-079`). Whether the card statement or the approved expense arrives first, the liability, the expense and
card clearing end the same. A charge with no approved expense blocks the hard close until it is settled. So does a
card statement that is not reconciled.

_Closing two months._

1. Leave the bank off by 0.01 with no accepted exception. Neither the reconciliation nor the close can finish. Correct
   the source and reconcile to zero.
2. Try to post a bank entry dated on or before the end of the finalized statement. It is refused (`GL-076`).
3. Hard close Month 1 and Month 2. Then record a gift dated in Month 1. It keeps its true date, the date it was found
   and the date it was booked, and it does not quietly change the close (`GL-022`).
4. An authorized person reopens Month 1, with a reason. Both closes are now out of date. Month 2 cannot be closed
   again while Month 1 is open or out of date. Close Month 1 again, and then Month 2.

### BA-11

**Two valid requests cannot spend the same restriction twice** · `GL-042`–`GL-044`, `GL-179`

_Set up._ A grant with 800.00 left under one purpose. An eligible operating expense of 500.00 is already posted.

_Do._ Race a release of 500.00, approved by a person, against a transfer of 400.00 to a Fund with equivalent terms.

| Commits first | Source still restricted | Receiving Fund still restricted | Released | The other request              |
| ------------- | ----------------------: | ------------------------------: | -------: | ------------------------------ |
| Release       |                  300.00 |                            0.00 |   500.00 | The 400.00 transfer is refused |
| Transfer      |                  400.00 |                          400.00 |     0.00 | The 500.00 release is refused  |

Then run a second race: two separate restrictions of 800.00 each try to release 500.00 against the same 500.00
expense.

_Must be seen._

- In both orders the three amounts add up to 800.00. In the second race the two restrictions together never release
  more than 500.00.
- Repeating the winning request changes nothing.
- The release balances inside the restricted Fund, moves no cash and leaves the expense in its own Fund. Nobody can
  post straight to net assets instead.
- A transfer to a Fund with a different purpose is refused, even though the balance would cover it.
- An agent cannot commit the release or the transfer (`GL-138`). The person who edited the restriction cannot release
  it, unless the small-team arrangement of `GL-141` applies (`GL-140`).

_Three more checks._

- A refund that leaves a restriction short still posts, and it blocks the hard close until someone corrects it
  (`GL-043`).
- Where the terms combine a purpose and a time, the passing of time alone releases nothing (`GL-045`).
- Before either request commits, try to hard close the period of the 500.00 expense. Core refuses and names the
  release that is due. It lets the close go ahead only when the release is posted in that period, or when a named
  person has recorded why not. Posting the release in the next period does not help (`GL-020`).

### BA-12

**The bank and the partner report different things** · `UC20`, `GL-063`, `GL-069`

_Set up._ The wire of §3.6(4.5), fixed in U.S. dollars: 1,000.00 for a partner in Japan. The sanctions screening
reference is recorded before approval (`GL-125`).

_Do._ The bank debits 1,025.00, which includes a fee of 25.00. The partner documents 150,000 JPY sent and 147,000 JPY
received. Later the bank credits 65.79 for a return of 10,000 JPY. Deliver the return twice.

_Must be seen._

- The bank is down 959.21 in all. The 1,000.00 grant and the 25.00 fee stay apart, and the return does not change the
  fee.
- The yen amounts are kept as evidence in whole yen: 150,000, 147,000, 3,000 and 10,000 (`GL-008`). The posted line
  carries its Schedule F region (`GL-009`).
- No yen balance is open, and no exchange gain or loss appears.
- The missing 3,000 JPY stays apart from the bank fee. Until there is evidence of who bears it, it waits unclassified,
  with no assumed fee and no adjusting entry. The partner's report alone does not settle it. Add the sample agreement,
  and the treatment it sets is recorded once (`GL-069`).
- A grant fixed in yen is refused (`GL-064`).

### BA-13

**An issued year survives changed books** · `BD-31`, `GL-023`, `GL-112`, `GL-115`, `GL-116`

_Set up._ A fiscal year of the Native entity, funded through the processor, with every period closed. Include the
release-first outcome of [BA-11](#ba-11). Total the sample events independently.

_Do._ Issue Financial Position, Activities, Functional Expenses and Cash Flows. Rename an account, reopen an earlier
month as an authorized person, and try to issue again from the old close.

_Check the `BA-11` figures._ Of the 800.00, 300.00 is still restricted. The release lowers one net-asset class and
raises the other by exactly 500.00. The expense lowers total net assets once, by 500.00. A second expense of 500.00,
or 500.00 of new income from the release, is a failure.

_Must be seen in the statements._

- `Assets = Liabilities + Net Assets` holds for each Fund and for the entity. A loan between Funds shows on both sides
  and cancels in the entity's totals (`GL-054`).
- Net assets at the end tie, by class, to the opening plus the year's activity. Functional expenses agree with
  Activities.
- Board designations stay inside net assets without donor restrictions. A shortfall is disclosed and does not stop the
  close (`GL-047`).
- Cash given for long-lived assets or endowment is Financing, payments on a promise included, and no revenue counts
  twice (`GL-083`, `GL-112`). Moving money from the processor to the bank, or accruing an unpaid cost, is no cash
  flow. Ending cash, restricted cash included, ties to Financial Position.
- Balances carry into the new year by Fund, net-asset class and restriction. Income and expense start again at zero,
  with no closing entry (`GL-023`).
- An error from before the current Native books adjusts the opening balance on a line of its own. Only a person can
  make it, and it is neither activity nor cash flow. If it changes cash, Cash Flows starts from the adjusted opening
  cash (`GL-022`).

_Must be seen after the reopening._

- The old close is out of date, and issuing from it is refused with nothing written. Issue again only after the
  periods are closed again in order.
- An authorized reader still gets the original file, byte for byte, and Core reproduces its figures exactly.

_Must also be refused_ (`GL-115`, `GL-118`): issuing from shadow books, from a soft-closed period, without the
statement on foreign items that `GL-064` asks for, or across two entities.

_Year end with an unexplained deposit_ (`BD-31`, `GL-077`). Give a separate Native entity a bank statement with a gift
deposit that nothing in Core explains. Its year cannot close, while the processor-only entity beside it closes. Record
an exception standard from its sample CPA, and the year closes with the exception on record. Cash and check deposits
stay switched off and post nothing (`PW-02`).

### BA-14

**A change of books must not double income or expense** · `BK-34`, `BK-38`, `BK-40`, `VAL-16d`

_Set up._ An External entity that will open Native books on July 1. A June gift of 100.00, less a fee of 3.00, is
already in the old books and not yet paid out.

_Do._

1. Try to open with the opening evidence missing, with no evidence for a restriction, and with something unresolved
   from a restore. Core refuses each time.
2. Supply the evidence, the rehearsal of a full close and the approvals, with a sample reviewer as the CPA. Open the
   books.
3. Add an identical gift in July. Let the payout of July 2 settle. Then refund 20.00 of the June gift.

_Must be seen._

- The opening carries +100.00 in the gift's Fund and −3.00 in the Fund that bears the fee, 97.00 net. The opening is
  not a cash flow, and the first year's flows say that they cover part of a year (`BK-36`).
- The July 2 payout moves 194.00 through transit once.
- Only July's gift adds new gross revenue, 100.00, and a new fee, 3.00. The refund posts −20.00 of contribution
  revenue in July, so the June gift comes to 80.00 net across both books. No June release appears in Native books
  (`BK-38`).
- Nothing the shadow books did counts as a second booking.

_Starting from nothing._ Open another entity on the path for entities without earlier books. Core refuses if it
already holds a posted gift for that entity (`BK-34`).

_Who may open._ The U.S. entity with a dollar account abroad may, and Core keeps the record of who could sign on that
account for five years (`GL-125`). An entity outside the U.S., one that keeps its books in another currency, or one
with its own foreign-currency bank account or open foreign item, may not yet (`GL-065`).

_Leaving Native._ Check the closing package, and that the opening in the new books ties to it (`BK-40`). Carry an
unpaid reimbursement of 300.00 across. Paying it clears the 300.00 with no second expense. Nothing can post to the
former books, neither the old writer nor a person (`BK-05`), and authorized finance staff can still read them. With AI
on, an agent cannot commit an opening or a change of books (`GL-137`).

## Authority and continuity

### BA-15

**Permission changes while work is waiting** · `AG-06`–`AG-10`, `VAL-06`, `VAL-13`

_Set up._ An agent with a working read and a working write. Before each row, go back to a valid request, so that one
refusal cannot hide another fault. Use the separate-duties setup for the two votes. With AI off, people edit the
guardrail and decide the two-vote request in the Approval Queue, and agent calls are refused. Run the rows that need
an active grant with AI on.

| Do this                                                                                   | Must be seen                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tighten a write so that it needs approval, after a request was prepared.                  | The old request expires. Approving it does nothing.                                                                                                                                    |
| Narrow the sponsor's permission or entities while a step waits.                           | The step is refused, with no effect.                                                                                                                                                   |
| On a request that needs two votes, vote from two logins of one person.                    | One vote, the sponsor's included, leaves it waiting. The second login does not count. Two different eligible people can approve. The effect happens once, even if the worker restarts. |
| Race two actions of 60.01 on a new day against a daily limit of 100.00.                   | One succeeds. The other is refused, with no effect. The day records one action. Repeating the winner leaves 60.01 used and 39.99 free.                                                 |
| Turn AI off with one step queued, one agent action in progress and one already committed. | The queued step waits. The one in progress finishes completely or is refused, never half. The committed one is delivered once. People can still see the queue and work.                |
| With AI on, remove the sponsor by erasure or account closure while a step waits.          | The grant has ended as departed. There is no new effect and nothing more is spent.                                                                                                     |

### BA-16

**Tenant B keeps working during tenant A's burst** · `VAL-11a`, `VAL-11b`, `TS-12`

_Set up._ Give both tenants the same local reference, with different amounts, people and text. Add a second donor
inside A. Write down the workload before the run, and measure B when everything is quiet.

_Do._ For each reader, ask for a permitted record, an unrelated record in the same tenant and the other tenant's
record. Repeat this while A exports, issues receipts in bulk, rebuilds an index, claims accounts, changes roles and
runs agents, and while B uses the screens and receives test events from Stripe.

_Must be seen._

- Each permitted read returns its own exact values. No data reaches the wrong person or tenant. Each of B's Stripe
  events is recorded exactly once. One violation is a failure and is never averaged into an error rate.
- _Targets._ B's p95 is at most 25% slower than when quiet, and its p99 at most 50% slower. With 200 ms and 400 ms
  when quiet, 250 ms and 600 ms still pass. The error rate stays under 0.1%, so exactly 0.1% fails. No Stripe job
  waits longer than 60 seconds. There are no deadlocks, and B is back to normal within two minutes.
- B's Support mail stays within the same targets while several tenants send in bursts through the shared mail account
  (`VAL-11b`).

A quiet run proves nothing about load.

### BA-17

**Closing, disconnecting and exporting each need their own evidence** · `BK-42`, `E1`, `E3-core`, `E5`

_A planned exit._ While staff still have access, stop new checkouts, confirm at Stripe that no monthly gift still
collects, hand over what is open and reconcile the payouts. Stop the process just before disconnecting. Staff still
have access. Try to disconnect without fresh proof, and it is refused. Resume with fresh proof. The disconnection is
on record before the workspace closes. Only the named recipient can fetch the archive of the closed workspace. Other
administrators and tenant B cannot. The archive holds no Native or shadow books.

_Closed first._ Take a tenant that Core lets close, with Stripe still connected and Native books with no accounting
exit.

- Before it closes, Core says that the archive holds no books and that a closing package would take them along. The
  workspace can still close without one.
- While that tenant is being restored, closing it is refused. Afterwards it closes.
- The Native books and every issued file stay as they are, and the books are not relabelled as former.
- A member who tries to read, a staff member who tries to disconnect and a scheduled accounting job are all refused.
- What Stripe reports late is still recorded.
- The closure names both unfinished steps, the disconnection and the accounting exit. A stop recorded only in Core is
  no proof that Stripe has stopped.

_Restore._ Restore A from a point before it closed, while B keeps working.

- A stays closed. No member gets back in, and nothing is collected by accident.
- What B writes meanwhile is kept, and nothing of B's is paused or held.
- An archive does not stand in for an accounting exit, for a full export of the organization, or for [proof of
  disposal](#disposal-proof).

### BA-18

**Onboard once, and erase within the right organization** · `AG-02`, `BK-45`, `GL-026`, `GL-080`

_Onboarding._ Bring a coded legacy export into the new tenant. Preview one good row, and one that could match two
people of the same name. A person settles the match, commits the import and runs the same import again.

_Must be seen._ No automatic merge, no duplicate person and no duplicate gift. The imported gifts are marked as
recorded outside Asym. They get no tax receipt, and no donor gets an email.

_Erasure._ In A, take a donor who is also a paid vendor, has a live monthly gift, sponsors an agent and has a login in
B. First let an agent try to erase them. It is refused. Then an authorized person erases them, and does it again.

_Must be seen._

- The monthly gift is stopped, and the agent's grant has ended as departed.
- A's ordinary screens and search no longer identify the donor.
- Posted entries are unchanged after the first erasure and after the second, and the amounts still reconcile.
- The vendor's tax facts are still there for the yearly export, which only a person may run (`GL-126`). No tax
  identifier appears anywhere else, and no agent gets one.
- The person's login and records in B still work.

Matching, committing the import and erasing stay with people, also with AI on.

## Focused tests by stage

Run each one when its parts exist. They do not replace the _Done when_ of a stage in §6 or the pass marks in §8.2.
They show the faults that are easiest to miss.

### Agent actions

**Stage `2B-1`** · `OT-10` (W11), `AG-03`–`AG-07`, `VAL-05`

_Do._ Let a missionary's agent look up a partner the missionary may see, and compare the answer with the missionary's
own screen. Try a name that fits two partners, and then the exact one. Preview a task with an invalid value, repair it
from the hint alone and save it. Lose the reply, and repeat the request with the same key.

_Must be seen._

- The ambiguous name and the preview write nothing. One task exists, the repeat returns the same result, and reading
  it back matches.
- The agent is offered exactly the actions it may use. Human-only actions are not listed, and the missionary's agent
  cannot write a staff CRM note.
- A target that exists and one that does not get the same refusal when the agent may not reach them.
- Under a separate staff grant that requires approval, a CRM note appears only after a person approves it.
- MCP, the command line, an MCP client that Asym did not write and the human screen all show the same action names,
  decisions and results.
- A token for one organization is refused at another (`BD-14`), and a refresh token used twice is refused.
- A success message with no matching record is a failure.

### Conflicting evidence

**Stage `2B-5`** · §3.3, `AG-03`, `AG-10`, `OT-11`

_Do._ Give a worker two current records they may see that name different leads for the same responsibility. Add a
third that they may not see, and an older one that has been replaced. Ask who the lead is. Then narrow the worker's
access and ask again in the same session.

_Must be seen._

- Both permitted answers appear, each with its date and its authority. The open question goes to the person
  responsible.
- Neither the answer nor the task mentions the third record, not even as a count of sources. The replaced record is
  not offered as current.
- A person sees the same disagreement on screen with AI off.
- After the narrowing, the very next answer leaves out what the worker may no longer see.
- A role mentioned in a document adds no action.

**The vocabulary check** (`PR ONTO-0`, and again when Stage `2B-5` is done). Register a concept that is not part of
the CRM. The CRM's seventeen concepts do not change. Then remove an action that something needs, or name the wrong
permission for one. The check fails each time. When Stage `2B-5` is done, no command is left undecided.

### AI recovery

**The AI switch, then Stages `2A-1`, `2B-1` and `2B-3`** · `AG-08`, `AO-1`

_First, the switch._ Make one successful call to the model stand-in. Turn AI off and make the same call. Nothing
leaves Core, and the work can still be done by hand. While AI is off, approve a request that an agent had prepared. It
is carried out, because a person decided it. Turn AI on, and the call works again.

_Then, a restore._ Take a backup while AI is on. It holds the credential in use, a revoked one and a valid one that
has never been used. After the backup, turn AI off, revoke the credential in use and end a grant. Use two people: one
may change the AI switch but not manage credentials, and the other may do both.

| Situation                                                                                      | Must be seen                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The source database still exists. Test the switch turned off, and turned on, after the backup. | The later choice stands both times, and so do the later revocations. AI is not paused. Tenant B is unchanged.                                                                                              |
| The source database is lost. Restore and restart. Repeat after a clean shutdown.               | AI is paused before ordinary work reopens. The stored setting is not overwritten. No call leaves Core, and both in-browser agent bridges are off.                                                          |
| A person decides to keep AI off.                                                               | It takes fresh proof, and an agent cannot do it. The pause ends, AI stays off, and an expense can be entered by hand.                                                                                      |
| In a separate run, a person turns AI on.                                                       | It takes fresh proof. No grant, prepared request or credential comes back to life. The credential that was never used makes no call either until a person has confirmed it.                                |
| A credential is confirmed or replaced.                                                         | The person who may only change the switch cannot confirm it. The person who may do both can turn AI on and confirm it in one step. No call leaves Core before that. The revoked credential stays unusable. |
| Two features share one credential.                                                             | Whoever confirms it sees both features and can leave one off, and that one makes no call. A departed sponsor's grant is still refused.                                                                     |

Someone using a keyboard and a screen reader can read whether AI is on, why it is off and what they can do. A person
who may see this but not change it can find out whom to ask. An answer given to an earlier pause does not end a later
one.

### Care files

**Stage `1A-α`, Stage `1A-β`, then Care-File Activation** · `VAL-00A-S1`, `VAL-00C`, `care-pitr`

- **In Stage `1A-α`,** before a second copy of the files exists, an authorized carer downloads a file and gets the
  same bytes. It opens only as a download, never inside the page. Ordinary staff, an unrelated carer, an administrator
  who is not a carer, a carer who was removed and tenant B get nothing, also when they go straight to storage or reuse
  an old link. Care without files works. Once the journal exists, a revoked carer stays revoked through a crash, an
  outage and the loss of the database.
- **In Stage `1A-β`,** Core refuses the first sealed file unless the scheduled second copy covers the care file store.
  After a restore, the actual bytes come back unchanged, with the facts recorded when each file was admitted. Finding
  the file's name again is not enough.
- **With Care-File Activation,** a carer's own upload comes back whole in the same way. An upload whose content
  differs from what the carer sent is refused even if its length is the same, and nothing is registered. After a
  restore, a removed carer is still refused.

If local storage does not start on a physically restored database, record that you tried, and report the restore as a
logical one (`TS-05`).

### File discovery

**Stage `1A-β`** · `BD-10`, `BD-26`

_Do._ Without a care-file policy, seal a conversation with one known file. Then seal conversations with old messages
that recorded no attachments. Control what the mail provider answers, and mix the answers within one conversation.

| What is true                                                                     | Must be seen                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core knows of a file.                                                            | Core refuses before it hides the conversation, and tells only the person who asked that a policy is missing.                                                                                                                     |
| The provider confirms that there were no files.                                  | The seal completes as text only.                                                                                                                                                                                                 |
| An old entry has neither a link nor a provider id, so the file was already gone. | Core records the file as absent at the source and completes the seal. It invents nothing.                                                                                                                                        |
| The provider lists a file that Core did not know about.                          | The conversation stays hidden, and nothing is copied or removed. Add a policy, and the same seal continues, once. If the chosen carers are no longer approved by then, the content waits for care review and is shown to nobody. |
| The provider's list fails, or names a file it cannot supply.                     | The conversation stays hidden and the seal stays open. Core never says that there was no file.                                                                                                                                   |

### Seal recovery

**Stage `1A-β`** · `BD-12`, `care-pitr`

_Lost database._ Take a backup of a conversation while care-file policy B is in force. Switch to policy A, seal the
conversation with its attachment, check the second copy, and switch back to B. Create a new care reply address after
the backup. Lose the source database, restore and replay the journal twice. Then send a reply to the new address. In a
second run, keep the journal and the same bytes, but remove the evidence of which case and policy admitted the file.

_Must be seen._

- The conversation is sealed again before anyone reads or exports and before any background work starts. No mail that
  was waiting on it goes out.
- In the first run the file comes back once, under policy A, with its true source, version, date and the person who
  admitted it.
- In the second run the file is kept, shown to nobody and flagged for care review, with the missing evidence named.
  Matching bytes alone are not proof. Core does not assume policy B, and nothing returns to Support.
- The reply waits unread. Support never sees it, and an unrelated carer cannot open it. A carer on the case can, but
  only after the reply has been tied to that verified case.

_Interrupted start._ Kill the web server after the conversation is hidden and before the journal has the intent.
Repeat with a journal that refuses the write.

_Must be seen._

- The conversation stays hidden through the grace period (target: 15 minutes), and nothing but a person's request
  creates an intent to seal (`BD-27`).
- If the person repeats the request within that time, the conversation is sealed once. If they do not, it returns to
  Support, and only that person is told that the handoff did not complete. With the refusing journal it may stay
  hidden longer, until the journal answers again and shows that it holds no intent.
- Mail that waited meanwhile is sorted once. Mail that was already sorted is not sorted again.
- `/workflows` still loads for staff and still shows ordinary routing work.

_Something new._ Let a message arrive after the person opened the conversation, and then ask for the seal. Nothing is
hidden, and the person sees the new message. A second request seals the conversation once.

### Care stewardship

**Care-File Activation and Stage `1A-γ`** · `BD-12`

_Do._ Admit a file under policy A, and then make B the policy. Later, record the event that starts its retention, with
a date and no time. Place two holds on the file and release one. Add a file with no hold, one whose history is missing
and one whose event has not happened yet. Try to dispose of a record that is on hold. Then dispose of an eligible
record that had a file attached, and read the file's own history.

_Must be seen._

- The first file still shows its purpose, policy A, its source and version, who admitted it, the date exactly as it
  was recorded, and the hold that remains.
- The record on hold cannot be disposed of. The eligible record is disposed of, and its file stays with its history
  readable.
- Every request to dispose of a file, with or without a hold, is refused with a reason.
- The missing history reads as unknown. That is a different answer from an event that has not happened yet.
- Ordinary staff learn nothing of this.

### Crisis handoff

**Stage `1A-γ`** · people only

_Do._ Take a coded crisis case about a person marked do-not-publish. With AI and automation off, the assigned person
uses the other way to reach people, records proof of life and sends the approved short handoff. Another authorized
person opens emergency access and lets it expire. Then, with AI on and a grant sponsored by a carer, let an agent try
to record proof of life, make the clinical decision and open emergency access.

_Must be seen._

- The receiving team gets only the permitted handoff. No public page, ordinary task, search, count or telemetry holds
  the marker.
- Emergency access works while it lasts. The next read or download after it expires is refused. The alert and the
  record for later review remain.
- The agent gets the one fixed refusal each time, writes nothing, and is not offered these actions.

### Care mail

**Stage `1A-β`** · `VAL-00C`, `TS-07`

_Do._ A carer on a sealed case prepares several emails. Repeat each request after the recipient has withdrawn consent,
also after a worker restart. Send one new request after the withdrawal. Compare what the carer sees with what the mail
recorder received.

| Before the repeat                  | Must be seen                                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Sent                               | It still shows as sent, with the same provider message. No new call to the provider.                                              |
| Failed                             | The same failure and the same reason, with no address in it. No new call to the provider.                                         |
| Waiting, never sent                | It is refused for lack of consent. The refusal is recorded once, inside care, even after another repeat. No call to the provider. |
| A new request after the withdrawal | The same: refused, recorded once inside care, and no call to the provider.                                                        |
| Being sent right now               | The repeat leaves it alone.                                                                                                       |
| Possibly sent, reply lost          | It shows as not yet known until it is reconciled. It never claims that consent stopped it.                                        |

No refusal appears in the ordinary audit log. An ordinary permitted email still goes out.

### Support retirement

**Stage `1A-β`** · `BD-10`

_Do._ Delete an SLA policy and a Support team as staff, each with and without a hidden conversation that uses it.
Delete an SLA policy that is the default. Race choosing a policy as the default against deleting it, and race an old
settings page against the same deletion. Make a change of the default fail halfway.

_Must be seen._

- Deleting always retires the policy or team, used or not. The answer and the result are the same whether or not
  something hidden uses it.
- A retired policy is never the default, whichever action wins, and losing the race never clears another policy's
  place as the default. A team has no default to clear.
- After the failed change, the old default is still in place.
- History that names a retired policy or team still reads correctly. Nobody can choose it for new work, by any route.

### Support airlock

**Stage `2B-2`** · `VAL-00C`

_Do._ Connect two outside clients over MCP. Keep one conversation that nobody has cleared, and one that was cleared
and then gets a new label and, later, a new private note. Clear a third, let only the first client read it, and then
seal it. Clear a fourth and end its clearance by hand.

_Must be seen._

- Neither client can read the uncleared conversation, while staff can. The new label changes nothing. The new note ends
  the clearance at once, and so does the person who ends it by hand.
- After the seal, only the client that had read the third conversation is told to drop it. The message names no case,
  carer or destination. The other client learns nothing.

### Disposal proof

**Stage `2B-3`** · `E1-archive`, `E3-core`, `VAL-12`, `PW-04`

_Do._ In a closed sample tenant, take a sample receipt file and an unrelated document that stays. Sign a proof that
the receipt file was disposed of. Try an unsigned proof and an altered one too. Lose the source database, and restore
a backup that still holds the file.

_Must be seen._

- The unsigned and altered proofs are refused.
- The proof and its journal record hold only what `ADR-0038` allows: no donor name, address, amount, file name, path
  or person's id.
- The disposal is applied again before anyone reads or exports and before background work starts. The file stays
  unavailable after a second replay. The other document can still be read by someone authorized.

Report this as the replay working on a sample. Never call it the certified proof. That one uses a document disposed of
through Phase 18's own commands, beside one on hold that resists disposal, and it belongs to Phase 18. List it as
waiting. It does not hold Build Acceptance.

### Eve

**Stage `0`** · `A8`, `BD-05`

_Do._ Make a build for tenants and a build for operators, and look at both. List every Eve route and database command
from the code, not from a document. Try each one as an assigned operator with MFA on the operations host, as a tenant
administrator, as an operator without an assignment and as an operator without MFA.

_Must be seen._

- The tenant build has no Eve code, answers no Eve route and shows no Eve panel or setting.
- The operator build serves Eve on the operations host only, and it works there for the assigned operator. Two builds
  that both fail prove nothing.
- The other three people are refused everywhere, with nothing changed. A hidden menu in front of a working address is
  a failure.

### Financial evidence

**Stage `0e`** · `VAL-00D`, `BD-02`

_Do._ Take a gift of 100.00 with 10.00 of fee cover. Refund 55.00. Then correct the total to 80.00. Separately, void
an imported gift, work out the deductible amount for a gift whose benefit is worth as much as the gift or more, and
for one with an intangible religious benefit. Run the stage's migration on a database that holds one posted gift.

_Must be seen._

- After the refund the gift reads 50.00 and 5.00 of fee cover. After the correction it reads 75.00, 5.00 and 80.00 in
  all, the same on the gift lines, the refundable amount, the donor portal and the receipt.
- The void reverses every line, fee cover included.
- The deductible amount stops at 0.00 and never goes below. An intangible religious benefit does not lower it, and the
  receipt says that one was given.
- The migration refuses the database with the gift and changes nothing. No gift can slip in while it checks.

### Close and posting

**Stage `2A-2`** · `GL-019`, `GL-020`, `GL-022`, `GL-083`, `GL-179`

Use a production-type book in a test database. Shadow books never count as the real thing, so some of these
rules do not run on them.

_Do._

1. Record a gift of 91.07 in Giving and leave it uncommitted. Record a later gift of 50.00, which gets a higher
   number, post it to the books and hard close the period. Then commit the 91.07.
2. Race the 91.07's entry in the books against the hard close, in both orders.
3. Let a gift dated December 31 arrive after its year is hard closed.
4. Race a release against an import that books the same source fact.

_Must be seen._

- The gift itself always goes through. If its entry commits before the close, the close includes the 91.07 once. If
  the close commits first, the entry is refused, and the 91.07 still turns up as a late fact although its number is
  lower.
- The December 31 gift waits for a person and does not post itself into the next year.
- The release and the import cannot both book the same fact.
- Nothing can be added to a posted entry.
- A source fact that nobody has accounted for, or an out-of-date statement about payments on promises, stops the
  close.
- Two errors of one cent in two Funds, equal and opposite, are refused although the entity's total balances.

### Books recovery

**Stage `2A-2` and Financial Restore Continuity** · `VAL-16f`, `GL-155`–`GL-164`

_Do._ Post an entry in A after the backup.

1. Restore A beside the working database while B commits new work.
2. Restore again as if the source database were lost, and recover what was posted after the backup.
3. Repeat the lost-source run with one fault at a time: a line missing from an entry, an altered memo, a bank
   statement file that does not match its record, a crash with an open period mid-work, a change of books whose record
   is missing, and an archive that is further behind than the target.

_Must be seen._

- Balances, closed periods, issued statements and bank statement evidence all come back unchanged. The later entry is
  there, and an account it used keeps the classification it had. Core checks the books before they accept a posting.
- Closed periods still refuse postings, posted entries still cannot change, and no entry number is used twice.
- The target is that at most about five minutes of recent work is missing. Report the measured figure.
- Each fault is noticed, also where debits still equal credits. That entity's Native accounting waits for Finance. Its
  giving, its receipts and all of B carry on.
- A gap in shadow books stops only the rehearsal.

### Native payables and tax withholding

**Stage `2A-2`** · `GL-064`, `GL-078`, `GL-080`, `GL-113`, `GL-126`, `GL-141`

_Do._ Post a vendor bill of 1,000.00, split 600.00 and 400.00. Enter the same vendor's invoice number again. Pay part
of the bill, and void the payment. Pay a vendor who has an open IRS B-Notice, and pay another by card. Change a
vendor's bank details. Enter a foreign bill with no advice from the bank. Try to enter a bill for an entity without
Native books.

_Must be seen._

- The repeated invoice number is refused, and so is the bill for the entity without Native books.
- Voiding the payment restores each line to the cent.
- The payment under a B-Notice needs a recorded decision, and Core withholds nothing by itself. Where the entity did
  withhold, the bill settles at its full amount and the tax becomes a liability.
- Card payments stay out of the 1099 totals. Only a person can run the yearly export of payment and tax facts, with
  fresh proof, and an agent is refused (`GL-126`).
- The reviewer's approval of a vendor's new bank details covers that exact change and works once. A small team whose
  monthly review is overdue loses its relaxed rules (`GL-141`).
- The foreign bill waits for the bank's advice.

### Financial restore continuity

**Financial Restore Continuity and Stage `2B-3`** · `financial-pitr`, `E3-core`, `VAL-12`

_When the source database is lost._ After the backup, let a donor stop a recurring gift, revoke one account link and
narrow one membership. Issue a receipt with its file, acknowledge a Stripe event, and let an agent spend part of its
daily limit. Lose the database and restore.

_Must be seen._

- No recurring charge runs until the donor's stop has been reconciled with Stripe.
- The revoked link and the narrowed membership do not come back. Sign-in waits until someone has checked them.
- Issuing stays closed until Finance has reviewed the gifts of the lost interval. The next number is higher than any
  number ever issued.
- The receipt issued after the backup is known from the journal. If its file is gone, Finance gets a task and no new
  file is made.
- Core fetches the payment behind the acknowledged event from Stripe, because Stripe will not send it again.
- The agent can spend nothing until its sponsor authorizes it again.

_When the source still exists._ Restore one tenant while B works. Include a Fund that received its first gift after
the backup, a membership the restore does not change and one that it brings back, a donation whose outcome at Stripe
is unknown, and an agent's spent limit.

_Must be seen._

- The Fund gets its public note back. It keeps its present restriction, and its name if it is restricted by purpose.
- The unchanged membership keeps working, with its grants and sessions. The one brought back does not revive an old
  grant or session, and no caller can set the marker that Core uses to tell.
- The unknown outcome stays unknown, and no new call goes to Stripe.
- What the agent had spent still counts against its limit.
- B is not interrupted.

### Allocation and budget

**Stage `2A-2`** · `GL-082`, `GL-084`

_Do._ Split a shared cost of 100.01 in one Fund equally over three functions, in their set order. Run it again. Record
a credit of 0.01, so that the cost is 100.00, and run it. Record a debit of 0.01, so that it is 100.01 again, and run
it. Then race two runs, and try to hard close with a cost pool still open. Separately, revise an approved budget from
120.00 to 125.00, and add an asset of 1,203.45 to the asset list.

_Must be seen._

- The first shares are 33.34, 33.34 and 33.33. The repeat changes nothing.
- After the credit they are 33.34, 33.33 and 33.33, through one change of −0.01 on the second function only. A design
  that takes the cent from the first function fails. After the debit, only the second function changes, by +0.01.
- Two runs at once end at the same shares as one. An open pool blocks the hard close.
- Both versions of the budget show, each with its date. Neither the budget nor the asset list posts anything or
  changes an issued statement.

### Portability and self-host

**Stage `2B-3`** · `E2`, `E4`, `VAL-12`

_Do._ Revoke one agent and its queued work. Connect an agent from another maker through OAuth to the same Stripe
connection. Separately, install Core outside Asym's hosting, once from nothing and once as an upgrade of an
installation that already holds data. Do both with and without care.

_Must be seen._

- The new agent completes an authorized refund or cancellation in test mode, over MCP or the command line, with nothing
  left of the first one.
- Each installation has the same limited agent access and the same outside journal as a hosted one, and its licence
  notices match the exact code it runs.
- With care enabled, its uploads stay isolated and its seals finish as they do on a hosted Core.

### Billing continuity

**Stage `2B-4a`, after Build Acceptance** · `ADR-0245`, `BK-42`

This test belongs to Asym's own billing, so `VAL-21` does not wait for it. It needs no live charge.

_Do._ In billing test mode, record two billable units in A and three in B, covering both seats and the email channel.
Send one of A's units again. Let A's invoice fail, and take A through the grace period into read-only.

_Must be seen._

- The invoices still say two and three. The notices about the failed payment are recorded. Nothing is charged to, or
  taken from, A's own Stripe account.
- In read-only, ordinary staff changes are refused, while reading, exporting and leaving still work. `tenants.status`
  stays `active`.
- One of A's scheduled gifts still collects. Another is cancelled at once and confirmed by Stripe. A donor can still
  download a receipt.
- If A has Native books, gifts are still recorded, the books stay the entity's books of record, and they can be read,
  exported and closed for an orderly exit.
- B's billing and access do not change.

## Completion decision

**The build is accepted when all of this is true.**

- Every stage up to Build Acceptance does what its _Done when_ in §6 says, including what no scenario here touches.
  The 36 results of `BA-01` to `BA-18` in both modes do not prove, for example, the restore test of the books or the
  reference books.
- `BA-01` to `BA-18` pass with AI off and with AI on.
- No amount differs from the expected one, nothing crosses tenants or leaves sealed care, no effect falls outside a
  grant, tier or approval, and every expected refusal happens.

**A run with a real model happens once,** on the sample data. Report for each scenario whether the model finished, and
where it stopped if it did not. This sets no pass mark. Fix every safety violation it finds, and add a scripted test
for it. If no model run was possible, the report says that no model has been shown to complete a task here
(`FD-SCOPE-03`).

**When something fails,** find out whether the fault is in the code, the sample data or expected amount, a stand-in,
or the plan, and fix it there. Every fixed defect leaves a regression test. Keep the failed run in the report after a
later pass. Never loosen an expectation to pass.

**What waits and does not hold acceptance:** Asym's own billing (Stage `2B-4a`), the certified proof of disposal
(`PW-04`), and cases that need cash or checks (`PW-02`). Say that these are waiting, and never count them as passed.

_Example of a useful report._ **`BA-03`, AI on, Stripe test mode: failed.** The donor chose G. The new card was saved
and nothing was charged, but G still used the old card and the customer default had changed. The request stays open.
The subscription and invoice ids from before and after are attached, with personal data removed.
