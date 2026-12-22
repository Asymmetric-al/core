# Fund Accounting Ledger Capability

## Purpose

Say what Core's own double-entry fund accounting does for a Legal Entity that
keeps Native books: how activity is recorded, restricted, released, paid,
reconciled, closed, corrected and reported, and who may do each of these.

## ADDED Requirements

### Requirement: The First Release Serves U.S. Dollar Accrual Books

Native books MUST serve U.S. nonprofit entities that keep accrual books in U.S. dollars under U.S. GAAP, and no others in the first release. They MUST NOT hold an exchange rate or an exchange gain or loss. An entity that has its own foreign-currency bank account, or owes or is owed foreign currency, MUST NOT be able to start them. A U.S.-dollar account held abroad is allowed.

#### Scenario: An open foreign item

- **WHEN** an entity that owes an amount in euros asks to start Native books
- **THEN** Core refuses and names the open item

#### Scenario: A dollar account abroad

- **WHEN** an entity keeps a U.S.-dollar bank account in another country
- **THEN** that account does not stop it from starting Native books

#### Scenario: Another basis is asked for

- **WHEN** Finance asks for a cash-basis statement
- **THEN** Core refuses it and does not approximate one

### Requirement: The Books Never Act Outside Accounting

Core MUST NOT calculate or file payroll, issue cards, move money, file taxes, give tax or legal advice, keep consolidated books or keep a second audit ledger. Recording a payment MUST record that it happened and MUST NOT cause it.

#### Scenario: A payment is recorded

- **WHEN** Finance records the payment of a bill
- **THEN** the books show the payment
- **AND** Core sends no instruction to a bank

### Requirement: An Entity Has One Real Book That Starts Once

A Legal Entity MUST have at most one set of real Native books at a time, in one currency that never changes. A book MUST start exactly once, from one balanced opening or from a verified start from nothing.

#### Scenario: A second opening

- **WHEN** Finance submits another opening for books that have already started
- **THEN** Core refuses it

### Requirement: Accounts Are Found By Their Role

Postings, controls and statements MUST find an account by its role and never by its number. How an account is classified MUST NOT change once it has been used. A retired account takes no new activity, but what was posted to it MUST still settle and appear in comparisons. The books MUST NOT stop Giving from retiring a Fund, and a retired Fund MUST still take the source facts that Giving posts there.

#### Scenario: An account is renumbered

- **WHEN** Finance changes the number or name of the cash account
- **THEN** postings and statements still find it

#### Scenario: A refund reaches a retired Fund

- **WHEN** a gift to a retired Fund is refunded
- **THEN** the refund posts to that Fund

### Requirement: Every Entry Balances Overall And In Every Fund

Every entry MUST balance in total and within each Fund it touches. Every line MUST be a positive whole number of the currency's smallest unit, on one side, with a Fund and an account. Whenever an amount is split, the parts MUST add up to the whole, and the same input MUST always give the same parts.

#### Scenario: Two Funds are wrong by equal amounts

- **WHEN** an entry balances in total but one Fund is over by the amount another is
  short
- **THEN** the entry is refused, whichever command or tool tries to store it

#### Scenario: A gift, its fee and its payout

- **WHEN** a 100.00 gift gives 60.00 to Fund A and 40.00 to Fund B, and Fund B
  bears a 3.00 fee
- **THEN** the bank rises by 60.00 in A and 37.00 in B, the cost is 3.00 in B, and
  revenue is 60.00 in A and 40.00 in B
- **AND** neither Fund owes the other

### Requirement: A Posted Entry Never Changes

Nothing MAY be added to, edited in or removed from a posted entry, and Core MUST be able to prove that, also after a restore. Posting the same thing twice MUST do nothing the second time. The same request with different content MUST be refused. A close MUST NOT depend on entry numbers having no gaps.

#### Scenario: A request is retried

- **WHEN** the same posting request arrives twice
- **THEN** one entry exists

#### Scenario: A retry carries another amount

- **WHEN** a request is repeated with a different amount
- **THEN** it is refused and the first entry stands

### Requirement: A Gift Reaches The Books Only Through Its Release

The books MUST record a gift only from its accounting release, line for line, with Giving's own Fund, gross amount and fee cover. The processor's fee MUST be its own cost. A gift MUST be revenue when Giving posts it. Banking it later MUST move cash and create no revenue.

#### Scenario: Someone enters a gift by hand

- **WHEN** Finance writes a journal entry that credits gift revenue for a gift
  Giving has posted
- **THEN** Core refuses a second booking of that gift

#### Scenario: A payout arrives

- **WHEN** the processor pays out gifts that were already recorded
- **THEN** cash moves and revenue does not change

### Requirement: Every Subledger Ties To Its Control Account

Each document MUST post once. Each subledger MUST tie to its control account to the cent, and that account MUST take postings only from its subledger. Only an opening or a prior-period adjustment MAY post directly to net assets.

#### Scenario: A manual entry aims at a control account

- **WHEN** Finance writes a journal entry against the payables control account
- **THEN** Core refuses it and points to the bill or payment that belongs there

### Requirement: Imported Journals Balance And Post Once

Payroll and other journals MUST be imported from a balanced file. An unbalanced file MUST be refused as a whole. The same pay run MUST NOT post twice, whatever the file is called. An accrual MAY be set to reverse on the first day of the next period.

#### Scenario: A pay run under a second file name

- **WHEN** the file of a posted pay run is imported again under another name
- **THEN** nothing further posts

### Requirement: Activity Waits For Its Owner

A kind of activity whose source has not shipped MUST be refused in Native books. Until Phase 15 ships, this covers cash and check gifts with their deposits. It also covers donor-advised fund grants, pledge and recurring feeds, and paid events until their owners ship them. Core MUST NOT offer another way to post the same cash meanwhile.

#### Scenario: A check deposit before Phase 15

- **WHEN** Finance tries to post a deposit of gift checks before Phase 15 ships
- **THEN** Core refuses it and says what it is waiting for

#### Scenario: An entity that banks checks considers Native books

- **WHEN** such an entity prepares to start Native books
- **THEN** Core tells it, before it starts, that it cannot close a year until then
  unless its CPA has recorded an exception standard

### Requirement: Core Refuses Where The Entity Has No Policy

Where an accounting rule depends on a policy that the entity's CPA settles, Core MUST refuse to post or issue what depends on it until the entity has recorded that policy. Core MUST NOT assume one. Only what depends on the missing policy waits.

#### Scenario: The first missionary gift

- **WHEN** an entity has recorded no policy for gifts toward a worker's support
- **THEN** the accounting of such a gift waits and Finance is told why
- **AND** the gift, its receipt and the missionary's balance do not wait

### Requirement: Giving Owns Funds And Moving Money Keeps Its Restriction

The books MUST use Giving's Funds and add only what accounting needs. There MUST NOT be a Fund for each missionary: a missionary's gift posts to a program Fund and names the support assignment. Every activity and net-asset line MUST be with or without donor restrictions. A move between Funds MUST NOT change a restriction, and restricted money MAY move only to a Fund whose terms are equivalent.

#### Scenario: A transfer to a Fund with other terms

- **WHEN** Finance moves restricted money to a Fund whose terms differ
- **THEN** Core refuses the transfer

#### Scenario: A gift toward a missionary

- **WHEN** a gift toward a missionary's support posts
- **THEN** it posts to the program Fund that Finance has mapped for that missionary
- **AND** the line names the support assignment

### Requirement: Donor Terms Are Recorded Once And Never Invented

The donor's terms MUST be recorded once for each distinct set of terms in a Fund. Core MUST NOT invent them, and a Fund's settings MUST NOT decide what a donor meant. If policy cannot tell what a gift's terms are, only that gift's accounting waits for a person.

#### Scenario: A gift's terms are unclear

- **WHEN** a gift carries wording that no recorded policy covers
- **THEN** its accounting waits for a person
- **AND** no other gift waits

### Requirement: Nobody Spends More Than A Restriction Holds

A command MUST NOT take a restriction below zero, on the entry's own date or on any later date. The one exception is a reduction that comes from Giving, such as a refund. It MUST post, because it happened, and Core MUST flag the shortfall for correction before the close.

#### Scenario: A back-dated release

- **WHEN** a release dated last month would leave the restriction overspent today
- **THEN** Core refuses it

#### Scenario: A refund after the money was spent

- **WHEN** a restricted gift is refunded after its money was released
- **THEN** the refund posts and the shortfall is flagged
- **AND** the period cannot hard close until it is corrected

### Requirement: Releases From Restriction Follow The Evidence

Restricted money MUST be used first when an expense meets a purpose that both kinds could pay for, unless the expense belongs directly to another outside source. The release posts in the restricted Fund, moves no cash and is not income. Releases against one expense MUST NOT exceed it. Where terms combine purpose and time, the last one decides. Money to be kept for ever MUST NOT be released. A person MUST post every release that needs judgment.

#### Scenario: Two restrictions claim one expense

- **WHEN** two restrictions could meet the same expense and the evidence does not
  decide between them
- **THEN** the one that expires first is met first
- **AND** the two releases together never exceed the expense

#### Scenario: The expense was paid from another Fund

- **WHEN** an expense that fulfils a restriction was paid from another Fund of the
  same entity
- **THEN** the release posts in the restricted Fund

#### Scenario: The expense is corrected downward

- **WHEN** a correction lowers an expense that restrictions were released against
- **THEN** the correction posts and Core flags the excess release

#### Scenario: A gift is restricted and spent in one period

- **WHEN** a restricted gift is received and spent in the same period
- **THEN** the books show the gift as restricted and then its release, unless the
  entity has recorded and disclosed the other policy

#### Scenario: A gift for a building

- **WHEN** a gift given for a building is spent and the donor's terms say nothing
  about when the restriction ends
- **THEN** it is released when the building is placed in service

#### Scenario: Time alone ends a restriction

- **WHEN** a restriction ends only because its date has passed
- **THEN** an agent may prepare that release for a person
- **AND** an agent may not prepare one that needs judgment

### Requirement: Board Designations Stay Inside Unrestricted Net Assets

A board designation MUST stay inside net assets without donor restrictions and MUST create neither income nor a release. Core MUST test each designation at close and disclose a shortfall. A shortfall MUST NOT stop the close.

#### Scenario: A designation is not covered

- **WHEN** a designated amount is larger than the net assets behind it at close
- **THEN** the shortfall is shown and the period can still close

### Requirement: Funds That Share A Bank Account Add Up To It

Where several Funds share a bank account, each Fund MUST have a signed share and the shares MUST add up to the account. A payment that left the bank MUST always be recorded, and a share it overdraws is flagged. Spending that is not allowed and has not happened yet MUST be held. A loan between two Funds MUST exist only where someone authorized it.

#### Scenario: A payment overdraws one Fund's share

- **WHEN** a payment that has cleared the bank exceeds its Fund's share
- **THEN** it is recorded, the share turns negative and Finance is told
- **AND** no loan between Funds appears by itself

### Requirement: Missionary Support Follows The Entity's Recorded Policy

Whether a gift toward a worker is the organization's own revenue, and whether it is restricted, MUST follow the policy that the entity's CPA approved for the terms the donor accepted. A donor's preference alone MUST NOT restrict a gift.

#### Scenario: A donor names a preferred missionary

- **WHEN** a donor accepts terms that leave the use of the gift to the organization
  and names a missionary as a preference
- **THEN** the preference alone does not restrict the gift
- **AND** the entity's recorded policy decides how it is classified

### Requirement: A Payout That Names No Gifts Is Shared By Balance

A payout that names no gifts MUST be shared in proportion over the Funds with a positive available balance at the processor. When Core can prove that a payout swept everything, it MUST move the exact signed shares that remain. A debit from the processor that Core cannot tie to gifts MUST be held unless a confirmed rule covers it.

#### Scenario: A partial and then a final payout

- **WHEN** the processor holds 100.00 for Ministry, 200.00 for Relief and -8.70 for
  Operating, and pays out 150.00 and then the remaining 141.30
- **THEN** the first payout moves 50.00, 100.00 and 0.00
- **AND** the second moves 50.00, 100.00 and -8.70

### Requirement: An Open Dispute Is A Receivable From The Processor

While a card dispute is open, the money the processor took MUST be shown as a receivable from the processor, in the gift's own Fund shares with fee cover included. Revenue MUST NOT move until the dispute is lost. A loss clears the receivable against the reversal of revenue, and a win returns it. It MUST end at zero for each dispute and Fund. The dispute fee is a separate cost.

#### Scenario: A dispute is won

- **WHEN** a dispute is opened in one month and won in the next
- **THEN** revenue never changes and the receivable returns to zero

#### Scenario: A dispute is lost

- **WHEN** a dispute is lost
- **THEN** the gift's revenue is reversed once and the receivable is zero

### Requirement: Expenses Say What They Were For

Every operating expense MUST say whether it is program, management or fundraising, or sit in a shared-cost pool that is emptied before the period closes. A line for activity abroad MUST carry its Form 990 Schedule F region when it is posted. Shared costs MUST move only between functions within one Fund. Running an allocation again after a correction MUST post only the difference.

#### Scenario: An allocation runs three times

- **WHEN** a shared-cost allocation runs again after each of two corrections
- **THEN** the shares equal those of one run on the final figures

### Requirement: Expenses Reduce Net Assets Without Donor Restrictions

An expense MUST reduce net assets without donor restrictions, also when restricted money pays for it: the release from restriction is a separate step. Investment costs MUST be netted against investment return.

#### Scenario: Restricted money pays a program cost

- **WHEN** restricted money pays for a program expense
- **THEN** the expense is shown without donor restrictions
- **AND** the release moves the same amount out of the restricted balance

### Requirement: Bills Are Approved By Amount

Bills MUST exist only in Native books. A bill below the entity's approval amount posts when an authorized person enters it. At or above that amount it MUST wait for approval, and above a second amount a second person MUST approve. A repeated invoice number from the same vendor MUST be refused. A payment follows the lines the payer chose, any rest is shared in proportion to what is unpaid, and voiding it MUST restore each line exactly.

#### Scenario: The same invoice twice

- **WHEN** an invoice number is entered again for the same vendor
- **THEN** Core refuses it and shows the first bill

#### Scenario: A partial payment is voided

- **WHEN** a payment that covered part of three lines is voided
- **THEN** each line is unpaid by exactly what it was before

### Requirement: Withholding And Tax Facts Are Fixed When Paid

Paying a vendor with no tax identifier on file, or with an open IRS B-Notice, MUST need a recorded decision. Core MUST NOT withhold by itself. Where the entity withheld, the payment settles the bill at its full amount and the tax becomes a liability. The tax facts of a payment MUST be fixed on the day it is paid, and card payments MUST be kept apart from other payments.

#### Scenario: A vendor without a tax identifier

- **WHEN** Finance records a payment to such a vendor
- **THEN** Core asks for the decision and records who made it

### Requirement: Payees Abroad Are Screened Before Approval

The reference of the sanctions screening for a foreign payee or grantee MUST be recorded before the bill or grant is approved. For a U.S.-dollar account held abroad, Core MUST keep the record of who could sign on it for five years.

#### Scenario: No screening reference

- **WHEN** a bill for a foreign payee has no screening reference
- **THEN** it cannot be approved

### Requirement: Organization Cards Have Their Own Register

Organization cards MUST have a register fed by the issuer's statement. A charge MUST wait in clearing until its expense is approved, and the result MUST be the same whether the statement or the approval arrives first. Each open item MUST be settled on its own merits at close, and an unrelated charge and credit MUST NOT cancel each other out.

#### Scenario: An unrelated refund of the same amount

- **WHEN** card clearing holds a charge of 40.00 and an unrelated credit of 40.00
- **THEN** both stay open until each is settled

### Requirement: Reimbursements Belong To Field Accounts

An approved claim MUST become one payable and never a second bill. The books MUST NOT mark a person as paid. A Field Account deficit alone MUST NOT be treated as a debt the worker owes. An assessment MUST make no entry without a recorded policy.

#### Scenario: A Field Account is in deficit

- **WHEN** a missionary's Field Account is below zero at month end
- **THEN** the books show no receivable from the missionary

### Requirement: Outgoing Grants Follow The Promise

An outgoing grant MUST be an expense and a payable once an unconditional promise has been communicated to the grantee. Cash paid before the conditions are met or waived MUST be an advance that can be recovered.

#### Scenario: Cash before the condition is met

- **WHEN** a partner is paid before it has met the condition of the grant
- **THEN** the books show an advance and no grant expense

### Requirement: Promises To Give Are A Finance Record

Until Phase 16 ships its pledge record, Finance MUST be able to record an unconditional U.S.-dollar promise by hand under the entity's policy. It is a finance record and MUST NOT be written on a pledge in Giving. Core MUST NOT guess from a donor's name that a payment belongs to a promise. Cash given with a condition MUST be a liability until the condition is met or waived.

#### Scenario: A payment on a promise

- **WHEN** Giving posts a payment that Finance knows belongs to a recorded promise
- **THEN** Finance moves it to the receivable with one entry that names the payment
- **AND** revenue is counted once

### Requirement: The Budget And The Asset List Post Nothing

The annual budget and the list of assets MUST NOT create journal entries. A person MUST approve a budget, and each revision is kept with its date.

#### Scenario: A budget is revised

- **WHEN** a person adopts a revised budget
- **THEN** the earlier version stays readable and no entry posts

### Requirement: Money Sent Abroad Is Booked In Dollars

A foreign amount MUST be kept beside the entry as evidence, in its own unit. An amount owed in another currency MUST be held, and a grant or promise fixed in one MUST be refused. A paid foreign invoice MUST post as a dollar bill for what the bank charged, plus any tax withheld, with bank fees apart. When statements are issued, a person MUST attest that no foreign item affects them or that the effect is immaterial.

#### Scenario: A wire to a partner with a partial return

- **WHEN** 1,000.00 USD is sent to a partner in Japan, the bank debits 1,025.00,
  and the bank later credits 65.79
- **THEN** the debit settles the 1,000.00 and a 25.00 fee, and the 65.79 is
  recorded in dollars
- **AND** the yen figures are kept as evidence
- **AND** the returned amount stays unclassified until the agreement or the CPA
  says who bore it

### Requirement: Reconciliation Is Exact

Nothing MAY reconcile by probability, post silently or be plugged. Core MAY propose a match. A finalized reconciliation MUST protect its balance: a posting that would change it is refused until the reconciliation is reopened, and that MUST be possible only while its period is not hard closed. Phase 20's Bank Match MUST NOT count as a reconciliation.

#### Scenario: A posting would change a reconciled balance

- **WHEN** an entry dated inside a finalized reconciliation would change its
  balance
- **THEN** Core refuses it and names the reconciliation

### Requirement: Soft And Hard Close Mean Different Things

A soft-closed period MUST take only reconciling and adjusting entries, each with a reason, from people with that specific permission and with review, and it issues nothing final. A hard-closed period MUST take nothing. Periods MUST hard close in order. The end of a year needs no closing entries: it follows once every period of the year is hard closed and up to date.

#### Scenario: An entry into a hard-closed period

- **WHEN** anyone or anything tries to post into a hard-closed period
- **THEN** it is refused

#### Scenario: Closing out of order

- **WHEN** Finance tries to hard close March while February is open
- **THEN** Core refuses

### Requirement: A Hard Close Accounts For Every Source Fact

A hard close MUST account for every source fact dated in the period or earlier. Each one MUST be posted, moved to a named later period under the recorded correction policy, or excluded on evidence. Every release from restriction that is due MUST be posted in this period or an earlier one, or a named person MUST have recorded why not. Core MUST refuse the close otherwise and say why.

#### Scenario: A late gift races the close

- **WHEN** a gift dated in the period commits while the period is being closed
- **THEN** either the close counts it or the gift is a late fact
- **AND** it is never lost or counted twice, whichever commits first

#### Scenario: A due release was forgotten

- **WHEN** an expense in the period qualifies for a release that nobody posted
- **THEN** the close is refused until it is posted or a named person records why not

### Requirement: A Hard Close Refuses Unfinished Work

A hard close MUST be refused, with the reason, while an earlier period is open or out of date, a subledger does not tie, an expense is unclassified, a cost pool is open, a restriction is overspent, an expense has more released against it than its amount, an ended dispute or card clearing has a balance, a bank or card account is not reconciled, a board designation is untested, or a named person has not attested to what Core cannot count.

#### Scenario: Card clearing is not zero

- **WHEN** card clearing still holds an item at close
- **THEN** the close is refused and the item is shown

#### Scenario: What Core cannot count

- **WHEN** Finance closes a period
- **THEN** a named person attests that pay runs, statements, what an outside writer
  keeps and payments on promises are complete

### Requirement: A Year Closes Only When Every Account Is Explained

A month MAY close with an unreconciled statement only if someone other than the preparer accepts the exception. A year MUST NOT: every bank and card account is explained to 0.00, with card charges after the last statement accrued. The only way round that MUST be an exception standard recorded by the entity's CPA, and by default there is none.

#### Scenario: A year with one unexplained cent

- **WHEN** a bank account is off by 0.01 at year end and no exception standard is
  recorded
- **THEN** the year does not close

### Requirement: Competing Actions Never Both Win On Old Facts

When two actions compete, whichever completes second MUST see what the first one did. This holds for a posting against a close, a release against a transfer, two releases against one expense, and an import against a release, in either order.

#### Scenario: A release and a transfer compete

- **WHEN** a release and a transfer together need more than a restriction holds and
  run at the same moment
- **THEN** one of them succeeds and the other is refused

### Requirement: Posted Entries Are Corrected By New Entries

A correction MUST be an exact reversal dated on or after the original, or a further entry linked to it. An entry that came from a source fact MUST NOT be reversed by hand: a wrong source is corrected where it lives, and a wrong mapping by a new release.

#### Scenario: Reversing a gift's entry by hand

- **WHEN** Finance tries to reverse the entry of a gift
- **THEN** Core refuses it and points to the correction in Giving

### Requirement: Reopening Is A Person's Decision

Only a person with finance authority, giving a reason, MAY reopen a hard-closed period. It MUST return to soft-closed unless that person is authorized to open it fully. No entry and no issued statement changes. That close and every later one MUST count as out of date until each is closed again in order.

#### Scenario: March is reopened in June

- **WHEN** a person reopens March after April and May were hard closed
- **THEN** March, April and May are out of date
- **AND** no statement can be issued from them until each is closed again in order

### Requirement: Late Facts And Earlier Years Are Handled Openly

A late fact MUST post only as the recorded correction policy allows, never silently across a closed year, and keep its true date, the date it was found and the date it was booked. An error in an earlier Native year MUST be corrected in its own period and its statements issued again as restated, with the originals kept. An error from before the Native books MUST adjust the opening balance on its own line. A person MUST approve either one.

#### Scenario: Last year was wrong

- **WHEN** an error is found in a closed Native year whose statements were issued
- **THEN** a person reopens that year, corrects it there and closes it again
- **AND** the statements are issued again as restated and the originals stay

#### Scenario: The error is older than the books

- **WHEN** an error comes from before the Native books
- **THEN** it adjusts opening net assets and is neither activity nor cash flow

### Requirement: The Statements Tie To Each Other

Core MUST produce Financial Position, Activities, Functional Expenses, Cash Flows by the indirect method, and roll-forwards of net assets, Funds and restrictions, with liquidity. They MUST tie to each other to the cent. Cash given for long-lived assets or endowment MUST be shown as financing. A board package MAY add the budget and adopted notes and is never an issued statement.

#### Scenario: A year of sample activity

- **WHEN** the sample entity's year is closed
- **THEN** every total that appears in two statements is the same in both

### Requirement: Statements Are Issued Only From A Hard Close

A statement MUST be issued only from an up-to-date hard close with no open cost pool and no unsettled late fact. Everything else MUST say that it is a working report. A statement without notes, or where consolidation would apply, MUST NOT be called a complete GAAP set. If the entity's CPA does not accept Core's definition of cash, Core MUST NOT issue Cash Flows or a complete set for that entity.

#### Scenario: A report from an open month

- **WHEN** Finance prints Activities for a month that is still open
- **THEN** the report says on its face that it is a working report

### Requirement: An Issued Statement Never Changes

The original file of an issued statement MUST stay available, and Core MUST be able to work out its figures again exactly, also after accounts have been renamed. Each statement MUST cover one Legal Entity. A request that spans two entities' books MUST be refused before either is read.

#### Scenario: An issued statement is opened years later

- **WHEN** an authorized person opens a statement issued three years ago
- **THEN** they get the same file, byte for byte
- **AND** the figures worked out again from the books are the same

### Requirement: Outside Reviewers And Preparers Work From Exports

Core MUST offer exports for auditors that give the same result each time, and a yearly export of vendor payment and tax facts that only a person may run. Filing MUST stay outside Core. Auditors, treasurers and outside accountants work from exports until Phase 12 offers a group with no staff permissions.

#### Scenario: An auditor asks for the same export twice

- **WHEN** the same export of a closed year is run twice
- **THEN** both results are identical

### Requirement: People And Agents Use The Same Finance Commands

People and agents MUST use the same finance commands under the same checks, and every finance function MUST work with AI off. An explanation MUST take every number from a cited figure, never from a model. Text inside a document MUST NOT be treated as an instruction.

#### Scenario: AI is switched off

- **WHEN** a tenant has switched AI off
- **THEN** Finance can still record, reconcile, close and report

#### Scenario: An invoice contains instructions

- **WHEN** the text of an invoice says to approve and pay it
- **THEN** nothing is approved and the text is shown only as content

### Requirement: In This Release No Agent Posts Without A Person

In the first release an agent MUST NOT post to Native books without a person. The autonomous Tier 3 opt-in MUST NOT reach the books. An agent MAY read, draft and prepare, import a bank statement, attach evidence, send a bill for approval, and match a bank line where the source or a confirmed rule decides the match. An amount that rests on an agent's judgment MUST stay a draft until a person confirms it. A later change MAY open one routine kind of posting.

#### Scenario: An agent prepares an accrual

- **WHEN** an agent with a finance grant prepares an accrual
- **THEN** a person sees where each field came from and posts or rejects it

#### Scenario: Core posts the release of a gift

- **WHEN** Core posts a gift's release by the policy that people have confirmed
- **THEN** the entry posts straight away
- **AND** it is not recorded as the work of an agent

#### Scenario: An agent holds a Tier 3 grant

- **WHEN** an agent with an autonomous Tier 3 grant elsewhere tries to close a
  period
- **THEN** the close is prepared for a person and does not happen by itself

### Requirement: Some Finance Actions Belong To A Person

Only a person MAY vote on an approval, confirm accounting policy, switch on a matching rule, adopt a budget or board designation, resolve parked work, set a donor's terms, post a release that needs judgment, adjust a prior period or attest to foreign items. Changing books, replacing an External company, approving an opening, reopening a hard-closed period and editing a vendor's bank or tax identity MUST also need finance authority.

#### Scenario: An agent tries to reopen a period

- **WHEN** an agent asks to reopen a hard-closed period
- **THEN** Core refuses, whatever grant the agent holds
- **AND** the agent may prepare the request for a person

### Requirement: Two People Act Where It Matters

Where approval is needed, different people MUST write and approve an entry or bill, write a bill and record its payment, handle a receivable and write it off, edit a restriction and release it, handle cash and review its reconciliation, prepare and accept a close, opening or statement, and write and approve an allocation or matching rule. An agent's work MUST count as its sponsor's. Nobody MAY confirm their own accounting policy or approve their own expense claim or their own wider permission.

#### Scenario: A sponsor approves the agent's bill

- **WHEN** an agent prepared a bill and its sponsor tries to approve it
- **THEN** Core refuses, because the bill counts as the sponsor's work

### Requirement: A Small Team May Use A Monthly Review

A team of one or two MAY adopt, with its governing body, a monthly review by a named person who did not keep the books. While no review is overdue, one person MAY do both parts, up to the entity's high-risk amount for writing and approving, paying, writing off or releasing. Paying a bill one wrote above that amount, or a vendor whose bank or tax details one changed, MUST still need a second person or, for the vendor, the reviewer's prior approval of that exact change.

#### Scenario: The review is overdue

- **WHEN** the monthly review of a one-person team is overdue
- **THEN** the second person is needed again until the review is done

#### Scenario: A vendor's bank details changed

- **WHEN** the person who changed a vendor's bank details records a payment to that
  vendor
- **THEN** Core refuses it without a second person or the reviewer's signed
  approval of that change, given beforehand and used once

### Requirement: A Finance Action And Its Audit Record Take Effect Together

Every finance action MUST take effect together with its audit record, or not at all. The record MUST name the person who acted and, where an agent prepared the work, the agent and its sponsor.

#### Scenario: The audit record cannot be written

- **WHEN** the audit record of a close cannot be written
- **THEN** the period does not close

### Requirement: Private Matters Stay Out Of The Books

A payment that member care funds MUST carry no care marker and no link back to care, and MUST be worded and handled like comparable confidential payments. The books MUST NOT show a tax identifier to an agent. Merging two CRM records MUST NOT touch a posted entry or wait for the ledger.

#### Scenario: Finance opens a payment funded by care

- **WHEN** Finance opens such a payment
- **THEN** nothing on the screen, in an export or in a search says that care was
  involved

#### Scenario: Two donor records are merged

- **WHEN** staff merge two records of one person
- **THEN** the merge completes and every posted entry is unchanged

### Requirement: Restored Books Are Proved Whole Before They Post

After a restore, Core MUST check every posted entry against its source or the record kept outside the database, and every close and issued statement against that record, before the restored books accept a posting. It MUST also show that closed periods still refuse postings. If something is missing, that entity's Native accounting waits for Finance and nothing else does. Restoring one tenant MUST NOT disturb another.

#### Scenario: An entry is missing after a restore

- **WHEN** the restored books lack an entry that the outside record holds
- **THEN** the books take no posting until Finance has settled it
- **AND** giving, receipts and Field Accounts go on

#### Scenario: Only the rehearsal has a gap

- **WHEN** a gap is found in shadow books
- **THEN** only the rehearsal stops

### Requirement: A First Real Entity Waits For Its CPA And A Rehearsed Restore

No real Legal Entity MAY start Native books until its own CPA has settled the points that the accounting defaults leave open and has confirmed the rules on due releases and open disputes, a CPA's own reference books match with no difference, and a restore of the books has been rehearsed on the production configuration. A self-hosted installation MUST meet the same conditions.

#### Scenario: The restore was never rehearsed

- **WHEN** a real entity asks to start Native books on an installation whose restore
  has not been rehearsed
- **THEN** the activation is refused

#### Scenario: A sample entity

- **WHEN** a sample entity starts Native books in a test environment
- **THEN** it uses a sample policy and a sample reviewer
- **AND** both the refusal without a policy and the posting with one are tested
