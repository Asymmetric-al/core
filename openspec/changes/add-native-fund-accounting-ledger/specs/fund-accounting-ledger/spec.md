# Fund Accounting Ledger Capability

## Purpose

Say what Core's own double-entry fund accounting does for a Legal Entity that
keeps Native books: how activity is recorded, restricted, released, paid,
reconciled, closed, corrected and reported, and who may do each of these.

## ADDED Requirements

### Requirement: The First Release Serves U.S. Dollar Accrual Books

Native books MUST serve U.S. nonprofit entities that keep accrual books in U.S. dollars under U.S. GAAP, and no others in the first release. They MUST follow FASB ASC 958 with ASU 2016-14 and ASU 2018-08, ASC 230 for cash flows, and the IRS Form 990 instructions. Core MUST refuse a basis that the books do not keep and MUST NOT approximate it.

#### Scenario: Another basis is asked for

- **WHEN** Finance asks for a cash-basis statement
- **THEN** Core refuses it and does not approximate one

### Requirement: An Entity With Foreign Items Cannot Start Native Books

Native books MUST NOT hold an exchange rate, an exchange gain or loss, or a manual exchange adjustment. An entity that has its own foreign-currency bank account, or owes or is owed foreign currency, MUST NOT be able to start them. A U.S.-dollar account held abroad is allowed. Before the books start, the organization MUST confirm in its accounting policy that every operation, field offices included, works in U.S. dollars.

#### Scenario: An open foreign item

- **WHEN** an entity that owes an amount in euros asks to start Native books
- **THEN** Core refuses and names the open item

#### Scenario: A dollar account abroad

- **WHEN** an entity keeps a U.S.-dollar bank account in another country
- **THEN** that account does not stop it from starting Native books

#### Scenario: A field office works in another currency

- **WHEN** the organization has not confirmed that a field office works in U.S.
  dollars
- **THEN** the entity cannot start Native books

### Requirement: A Small Finance Team Can Run The Books In Core

A finance team of one to five MUST be able to run and defend a month and a year in Core without side spreadsheets. It can record Fund activity, pay bills, reconcile, close, explain every balance, reproduce every statement it issued, and leave with its books.

#### Scenario: A month end with two people

- **WHEN** a finance team of two takes the sample entity through a month end
- **THEN** every step is done in Core and every balance opens its sources
- **AND** no figure had to be worked out in a spreadsheet beside the books

### Requirement: The Books Never Act Outside Accounting

The books MUST NOT calculate or file payroll, issue cards, move money, hold funds, store bank credentials, file taxes, give tax or legal advice, consolidate entities, import old desktop formats, show batches of personal card transactions, score donors' wealth, or keep a second audit ledger. Recording a payment MUST record that it happened and MUST NOT cause it.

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

Postings, controls and statements MUST find an account by its role and never by its number. How an account is classified MUST NOT change once it has been used. Core MUST offer a starter chart of accounts that gives every role one account, and an entity adapts it at its opening.

#### Scenario: An account is renumbered

- **WHEN** Finance changes the number or name of the cash account
- **THEN** postings and statements still find it

### Requirement: Retired Accounts And Funds Still Settle

A retired account MUST take no new activity, but what was posted to it MUST still settle and appear in comparisons. The books MUST NOT stop Giving from retiring a Fund, and a retired Fund MUST still take the source facts that Giving posts there.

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

- **WHEN** a 100.00 gift gives 60.00 to Fund A and 40.00 to Fund B, Fund B bears a
  3.00 fee, and the processor pays out 97.00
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

#### Scenario: Someone tries to edit a posted entry

- **WHEN** any command or tool tries to change, extend or remove a posted entry
- **THEN** the database itself refuses it

### Requirement: A Gift Reaches The Books Only Through Its Release

A gift with an amount in Giving, other than one imported as history, MUST be booked only from its accounting release, line for line, with Giving's own Fund (for a missionary's gift, the program Fund it maps to), gross amount and fee cover. The processor's fee MUST be its own cost, without donor restrictions, in the Fund that bears it. An entry that starts in the books MUST be a journal entry, not a release.

#### Scenario: Someone enters a gift by hand

- **WHEN** Finance writes a journal entry to book a gift that Giving has posted
- **THEN** Core refuses a second booking of that gift

### Requirement: Moving An Amount Already Booked Is No Second Booking

A later entry that moves an amount already booked for a gift, from its liability to revenue or from revenue to the receivable of a promise, MUST name the gift and is no second booking of it. It MUST keep the Fund and the donor's terms of that gift line. It MUST NOT move more than the gift line still has there, nor more than is still owed on the promise.

#### Scenario: Half of a condition is met

- **WHEN** half of the condition of a 100.00 gift is met
- **THEN** an entry that names the gift moves 50.00 from the liability to revenue, in the
  same Fund
- **AND** a further entry for more than the 50.00 that is left is refused

#### Scenario: The promise stands in another Fund

- **WHEN** Finance moves a payment to the receivable of a promise that was recorded in
  another Fund
- **THEN** Core refuses the entry
- **AND** Finance first corrects the Fund where it is wrong: the gift in Giving, or the
  promise in the books

### Requirement: A Gift Is Revenue When Giving Posts It

A gift that is released MUST be revenue when Giving posts it, unless it was given with a condition or the organization holds it only as an agent. Then it MUST be a liability, as the confirmed policy or the person who settled its terms decides. A gift dated before the opening or in a hard-closed period MUST follow the Correction Posting Policy. Banking a gift later MUST create no revenue.

#### Scenario: A payout arrives

- **WHEN** the processor pays out gifts that were already recorded
- **THEN** cash moves and revenue does not change

#### Scenario: A gift with a condition

- **WHEN** Giving posts a gift that was given with a condition
- **THEN** its release books a liability and no revenue
- **AND** as the condition is met or waived, an entry that names the gift moves that
  part from the liability to revenue

#### Scenario: Money held only as an agent

- **WHEN** Giving posts money that the organization holds only as an agent
- **THEN** its release books a liability and no revenue

### Requirement: A Reduction Of A Gift Follows Where Its Amount Stands

A refund, a lost dispute or any other reduction from Giving MUST first reduce what is still a liability for that gift line, then what stands in revenue, and last what was moved to the receivable of a promise, which it restores. What a correction takes from a liability to another Fund MUST be a liability there too. An opening MUST carry each such liability by gift and Fund.

#### Scenario: A conditional gift is refunded after half of its condition is met

- **WHEN** 50.00 of a conditional gift of 100.00 has moved to revenue and 60.00 is
  refunded
- **THEN** the liability falls by 50.00 to zero and revenue falls by 10.00, in the same
  Fund

#### Scenario: Its dispute is lost after the opening

- **WHEN** an opening carries 100.00 as a receivable from the processor for a disputed
  gift and 50.00 of that gift as a liability, and the dispute is lost afterwards
- **THEN** the loss takes 50.00 from the liability and 50.00 from revenue
- **AND** the receivable and the liability are both zero

#### Scenario: A payment on a promise is refunded

- **WHEN** a gift that was moved to the receivable of a promise is refunded
- **THEN** the promise is owed again, and its revenue stays counted once
- **AND** if the donor also ends the promise, that is a decrease of the promise

### Requirement: A Refund Of Money Already Passed On Waits For A Decision

A reduction that finds nothing left of the gift line in a liability, in revenue or in a promise MUST be held until Finance decides who owes it. This happens when money held only as an agent was passed on before its refund. Core MUST NOT charge it to a Fund by itself.

#### Scenario: The donor is refunded after the money was passed on

- **WHEN** 200.00 held as an agent was paid to its recipient and the donor is then
  refunded 200.00
- **THEN** the refund is shown as held work, and the period does not close on it unseen
- **AND** Finance records it as owed by the recipient, or as a cost of the organization
  in the Fund it names

### Requirement: Every Subledger Ties To Its Control Account

Each document MUST post once. Each subledger MUST tie to its control account to the cent, and that account MUST take postings only from its subledger. Only an opening or a prior-period adjustment MAY post directly to net assets.

#### Scenario: A manual entry aims at a control account

- **WHEN** Finance writes a journal entry against the payables control account
- **THEN** Core refuses it and points to the bill or payment that belongs there

### Requirement: Imported Journals Balance And Post Once

Payroll and other journals MUST be imported from a balanced file. This covers housing allowance lines and advances under an accountable plan. An unbalanced file MUST be refused as a whole. The same pay run MUST NOT post twice, whatever the file is called. An accrual MAY be set to reverse on the first day of the next period.

#### Scenario: A pay run under a second file name

- **WHEN** the file of a posted pay run is imported again under another name
- **THEN** nothing further posts

### Requirement: Activity Waits For Its Owner

A kind of activity whose source has not shipped MUST be refused in Native books. Until Phase 15 ships, this covers every gift that arrives without the online processor: cash and checks with their deposits, wires, bank-direct ACH, church remittances and stock. A gift in kind and one imported as history have their own rules. Donor-advised fund grants, pledge feeds and paid events wait for their owners. Core MUST NOT offer another way to post the cash of a refused activity.

#### Scenario: A check deposit before Phase 15

- **WHEN** Finance tries to post a deposit of gift checks before Phase 15 ships
- **THEN** Core refuses it and says what it is waiting for

#### Scenario: A church's wire before Phase 15

- **WHEN** a church sends its gifts by wire before Phase 15 ships
- **THEN** Core refuses to book the wire in the same way
- **AND** the bank statement stays unexplained by that amount, so a month can close only
  on an accepted exception and the year cannot close

#### Scenario: An entity that receives such gifts considers Native books

- **WHEN** an entity that receives any of these gifts prepares to start Native books
- **THEN** Core tells it, before it starts, that it cannot close a year until Phase 15
  ships, because its bank account would stay unexplained

#### Scenario: A monthly card gift

- **WHEN** Giving posts the next gift of a monthly card giver
- **THEN** it is an ordinary gift and reaches the books through its release

### Requirement: Spending Is Booked By Hand Until Its Part Ships

Spending is not refused. Until payables, card clearing, reimbursements and outgoing grants ship, Finance MUST be able to book what was paid or owed for them by manual or imported entry to ordinary accounts, and their control accounts stay unused.

#### Scenario: Rent is paid before payables ship

- **WHEN** Finance books the rent it paid and payables have not shipped
- **THEN** the entry posts to ordinary expense and cash accounts
- **AND** the payables control account stays unused

### Requirement: A Later Part Takes Over Once What Is Still Owed

When a part such as payables ships, it MUST start on a date that Finance sets. What was booked by hand and is still owed on that date MUST be entered there once, against the account in which it stands, and MUST NOT be booked as an expense again. What was already paid stays as booked.

#### Scenario: A bill booked by hand is still unpaid

- **WHEN** payables start and a bill of 500.00 that Finance booked by hand is not paid
  yet
- **THEN** it is entered as a bill against the liability in which it stands, in the same
  Fund
- **AND** what the entity owes and its expense do not change

### Requirement: Card Debt Is Attested Until Card Clearing Ships

Until card clearing ships, what is owed on an organization card MUST be an ordinary liability. The person who attests at each hard close to what Core cannot count MUST also attest that it agrees with the card statement, with later charges accrued. The close tests of card accounts start when card clearing ships.

#### Scenario: A year ends with a card balance

- **WHEN** Finance closes a year before card clearing ships and owes 800.00 on its card
- **THEN** a named person attests that the liability of 800.00 agrees with the card
  statement and the later charges
- **AND** the close does not wait for card rows that Core cannot import yet

### Requirement: Core Waits Where The Organization Has Confirmed No Policy

Where an accounting rule depends on a policy that differs between organizations, Core MUST NOT post or issue what depends on it until the organization's authorized accountant or finance authority has confirmed a policy version, as Phase 20 D4 says. Core MAY offer a starting policy, but MUST NOT use it before it is confirmed. Only what depends on the missing policy waits.

#### Scenario: The first missionary gift

- **WHEN** an entity has confirmed no policy for gifts toward a worker's support
- **THEN** the accounting of such a gift waits and Finance is told why
- **AND** the gift, its receipt and the missionary's balance do not wait

#### Scenario: One person confirms the policy

- **WHEN** the only finance person of an organization has finance authority and confirms
  the starting policy
- **THEN** the policy is in force and names who confirmed it

### Requirement: Giving Owns Funds And Moving Money Keeps Its Restriction

The books MUST use Giving's Funds and add only what accounting needs. There MUST NOT be a Fund for each missionary: a missionary's gift posts to a program Fund and names the support assignment. Every activity and net-asset line MUST be with or without donor restrictions. A move between Funds MUST NOT change a restriction, and restricted money MAY move only to a Fund whose terms are equivalent, and the donor's terms go with it.

#### Scenario: A transfer to a Fund with other terms

- **WHEN** Finance moves restricted money to a Fund whose terms differ
- **THEN** Core refuses the transfer

#### Scenario: A gift toward a missionary

- **WHEN** a gift toward a missionary's support posts
- **THEN** it posts to the program Fund that Phase 20's Designation Mapping gives for
  that missionary
- **AND** the line names the support assignment

#### Scenario: A gift that is not toward a missionary

- **WHEN** a gift that is not toward a missionary posts
- **THEN** the mapping version resolves it to Giving's own Fund without an assignment by
  Finance
- **AND** the Mapping Coverage Manifest shows that result like any other

### Requirement: Donor Terms Come From Giving And Are Never Invented

The books MUST read a donor's terms from the snapshot that Giving froze with the gift line, and keep one restriction for each distinct set of terms in a Fund. Core MUST NOT invent terms, and a later change to a Fund's settings MUST NOT change what a donor accepted. If policy cannot tell what a gift's terms are, only that gift's accounting waits for a person.

#### Scenario: A gift's terms are unclear

- **WHEN** a gift carries wording that no recorded policy covers
- **THEN** its accounting waits for a person
- **AND** the gift itself, its receipt, the missionary's balance and every other gift
  do not wait

### Requirement: Nobody Spends More Than A Restriction Holds

A command MUST NOT take a restriction below zero, on the entry's own date or on any later date. The one exception is a reduction that comes from Giving, such as a refund. It MUST post, because it happened, and Core MUST flag the shortfall for correction before the close.

#### Scenario: A back-dated release

- **WHEN** a release dated last month would leave the restriction overspent today
- **THEN** Core refuses it

#### Scenario: A refund after the money was spent

- **WHEN** a restricted gift is refunded after its money was released
- **THEN** the refund posts and the shortfall is flagged
- **AND** the period cannot hard close until it is corrected

### Requirement: Restricted Money Is Used First

Restricted money MUST be used first when an expense meets a purpose that both kinds could pay for, unless the expense is directly attributable to another specific outside source. An expense paid from another Fund of the entity still fulfils the restriction, and the release MUST post in the restricted Fund. Where the evidence does not decide between several restrictions, the one that expires first MUST be met first.

#### Scenario: Two restrictions claim one expense

- **WHEN** two restrictions could meet the same expense and the evidence does not
  decide between them
- **THEN** the one that expires first is met first
- **AND** the two releases together never exceed the expense

#### Scenario: The expense was paid from another Fund

- **WHEN** an expense that fulfils a restriction was paid from another Fund of the
  same entity
- **THEN** the release posts in the restricted Fund

### Requirement: Releases From Restriction Follow The Evidence

A release MUST NOT exceed what is left of its expense, or of the cost of its asset, across every restriction that claims it. It moves no cash and is not income. Where terms combine a purpose and a time, the last of them MUST decide. Money to be kept for ever MUST NOT be released. Every release MUST use one account role for releases, with the net-asset class on each line. A person MUST post every release that needs judgment, and an agent MAY prepare only one that rests on time alone.

#### Scenario: The expense is corrected downward

- **WHEN** a correction lowers an expense that restrictions were released against
- **THEN** the correction posts and Core flags the excess release

#### Scenario: A gift is restricted and spent in one period

- **WHEN** a restricted gift is received and spent in the same period
- **THEN** the books show the gift as restricted and then its release
- **AND** they show it as unrestricted only under a recorded policy that the entity
  applies consistently and discloses

#### Scenario: A gift for a building or equipment

- **WHEN** a gift given for a building or equipment is spent and the donor's terms
  say nothing about when the restriction ends
- **THEN** it is released when the asset is placed in service

#### Scenario: Time alone ends a restriction

- **WHEN** a restriction ends only because its date has passed
- **THEN** an agent may prepare that release for a person
- **AND** an agent may not prepare one that needs judgment

#### Scenario: Restricted money of an opening has a last day

- **WHEN** an opening brings restricted money with the last day of its restriction
- **THEN** a person says whether the day alone ends the restriction or the money must
  also be spent on its purpose
- **AND** the opening is not approved before that is said

### Requirement: Board Designations Stay Inside Unrestricted Net Assets

A board designation MUST stay inside net assets without donor restrictions and MUST create neither income nor a release. Core MUST test each designation at close and disclose a shortfall. A shortfall MUST NOT stop the close.

#### Scenario: A designation is not covered

- **WHEN** a designated amount is larger than the net assets behind it at close
- **THEN** the shortfall is shown and the period can still close

### Requirement: Funds That Share A Bank Account Add Up To It

Where several Funds share a bank account, each Fund MUST have a signed share and the shares MUST add up to the account. A payment that left the bank MUST always be recorded, and a share it overdraws is flagged. Spending that is not allowed and has not happened yet MUST be held. A loan between two Funds MUST exist only where someone authorized it. Both sides MUST show, and they MUST cancel in the entity's totals.

#### Scenario: A payment overdraws one Fund's share

- **WHEN** a payment that has cleared the bank exceeds its Fund's share
- **THEN** it is recorded, the share turns negative and Finance is told
- **AND** no loan between Funds appears by itself

#### Scenario: One Fund lends to another

- **WHEN** an authorized loan of 500.00 from General to Relief is open
- **THEN** each Fund shows its side of the 500.00
- **AND** the entity's total assets and liabilities do not contain it

### Requirement: Missionary Support Follows The Entity's Recorded Policy

Whether a gift toward a worker is the organization's own revenue, and whether it is restricted, MUST follow the organization's confirmed policy for the terms the donor accepted. A donor's preference alone MUST NOT restrict a gift.

#### Scenario: A donor names a preferred missionary

- **WHEN** a donor accepts terms that leave the use of the gift to the organization
  and names a missionary as a preference
- **THEN** the preference alone does not restrict the gift
- **AND** the entity's recorded policy decides how it is classified

### Requirement: A Payout That Names No Gifts Is Shared By Balance

A payout that names no gifts MUST be shared in proportion over the Funds with a positive available balance at the processor. When Core can prove that a payout swept everything, it MUST move the exact signed shares that remain. A payout that fails, is cancelled or is reversed MUST return the same Fund shares to the processor balance. A debit from the processor that Core cannot tie to gifts MUST be held unless a confirmed rule covers it.

#### Scenario: A partial and then a final payout

- **WHEN** the processor holds 100.00 for Ministry, 200.00 for Relief and -8.70 for
  Operating, and pays out 150.00 and then the remaining 141.30
- **THEN** the first payout moves 50.00, 100.00 and 0.00
- **AND** the second moves 50.00, 100.00 and -8.70

#### Scenario: The bank sends a payout back

- **WHEN** a payout that moved 50.00 for Ministry and 100.00 for Relief fails
- **THEN** 50.00 and 100.00 return to the processor balance of the same two Funds
- **AND** revenue does not change

### Requirement: An Open Dispute Is A Receivable From The Processor

While a card dispute is open, the money the processor took MUST be a receivable from the processor and MUST NOT count as cash. It MUST be shared as Giving would share the loss: over what is left of each line of the gift, fee cover included. An open dispute MUST NOT change the gift's revenue or liability. A loss clears the receivable against what a refund would reduce, and a win returns it. It MUST end at zero for each dispute and Fund. The dispute fee is a separate cost.

#### Scenario: A dispute is won

- **WHEN** a dispute is opened in one month and won in the next
- **THEN** revenue never changes and the receivable returns to zero

#### Scenario: A dispute is lost

- **WHEN** a dispute is lost
- **THEN** the gift is reversed once, in its liability or in revenue, and the receivable
  is zero

#### Scenario: A lost dispute is won later

- **WHEN** a dispute is won after it was lost
- **THEN** Giving's reinstatement restores once what the loss reduced, and the money
- **AND** the receivable, already cleared by the loss, stays at zero

#### Scenario: A dispute after a partial refund

- **WHEN** a gift gave 100.00 to Relief and 3.00 of fee cover to Operating, 40.00 of
  the Relief line was refunded, and the other 63.00 is disputed
- **THEN** the receivable is 60.00 in Relief and 3.00 in Operating
- **AND** a loss clears both to zero

#### Scenario: Only part of a gift is disputed

- **WHEN** 60.00 in Relief and 3.00 in Operating are left of a gift and 21.00 of it is
  disputed
- **THEN** the receivable is 20.00 in Relief and 1.00 in Operating
- **AND** a loss reverses the same shares

#### Scenario: More is taken than is left of the gift

- **WHEN** the processor takes more than what is left of the gift
- **THEN** the excess belongs to no line of the gift and is held for Finance unless a
  confirmed rule covers it

### Requirement: An Open Dispute Follows An Opening And A Corrected Fund

An opening of Native books MUST carry each open dispute as a receivable by gift and Fund, and the decision MUST clear it in the current books. When a gift is corrected to another Fund while its dispute is open, the receivable MUST move with the disputed part, and cash MUST move only for the rest.

#### Scenario: A dispute from before the opening is lost

- **WHEN** a dispute that was open at the opening is lost afterwards
- **THEN** the loss is booked once, in the Native books, and clears the receivable that
  the opening carried

#### Scenario: A disputed gift moves to another Fund

- **WHEN** 40.00 of a 100.00 gift to Relief is disputed, and staff then correct the gift
  to Ministry
- **THEN** the receivable of 40.00 and cash of 60.00 move from Relief to Ministry
- **AND** the decision brings the receivable to zero in Ministry

### Requirement: Expenses Say What They Were For

Every operating expense MUST say whether it is program, management or fundraising, or sit in a shared-cost pool that is emptied before the period closes. A line for activity abroad MUST carry its Form 990 Schedule F region when it is posted. Shared costs, joint costs included, MUST move only between functions within one Fund. Running an allocation again after a correction MUST post only the difference.

#### Scenario: An allocation runs three times

- **WHEN** a shared-cost allocation runs again after each of two corrections
- **THEN** the shares equal those of one run on the final figures

### Requirement: Expenses Reduce Net Assets Without Donor Restrictions

An expense MUST reduce net assets without donor restrictions, also when restricted money pays for it: the release from restriction is a separate step. Investment costs MUST be netted against investment return.

#### Scenario: Restricted money pays a program cost

- **WHEN** restricted money pays for a program expense
- **THEN** the expense is shown without donor restrictions
- **AND** the release moves the same amount out of the restricted balance

### Requirement: Bills Follow The Organization's Approval Policy

Bills MUST exist only in Native books, and a vendor MUST be a CRM Party with that role. By default a bill posts when an authorized person enters it. Where the organization asks for two people, the bill MUST wait for approval by someone other than its writer, and an organization MAY ask for a second approver above a higher amount. A repeated invoice number from the same vendor MUST be refused. AI MAY help to read a bill only under the rules that hold for receipts.

#### Scenario: An organization that has chosen nothing

- **WHEN** an authorized person enters a bill in an organization that has set no approval
  policy
- **THEN** the bill posts with that person's reason, confirmation and audit record

#### Scenario: A bill above the second amount

- **WHEN** an organization asks for a second approver above an amount, a bill is above
  it, and one person other than its writer has approved it
- **THEN** it still waits for a second approver

#### Scenario: The same invoice twice

- **WHEN** an invoice number is entered again for the same vendor
- **THEN** Core refuses it and shows the first bill

#### Scenario: AI reads a bill

- **WHEN** a person lets AI read an uploaded bill
- **THEN** the person confirms each field before it becomes part of the bill
- **AND** the bill can be entered by hand just as well

### Requirement: A Payment Settles Lines And A Void Restores Them

A payment MUST follow the lines the payer chose, and any rest MUST be shared in proportion to what is unpaid. Voiding a payment MUST restore each line exactly.

#### Scenario: A partial payment is voided

- **WHEN** a payment that covered part of three lines is voided
- **THEN** each line is unpaid by exactly what it was before

### Requirement: Withholding And Tax Facts Are Fixed When Paid

Paying a vendor with no tax identifier on file, or with an open IRS B-Notice, MUST need a recorded decision. Core MUST NOT withhold by itself. Where the entity withheld, the payment settles the bill at its full amount and the tax becomes a liability. The tax facts of a payment MUST be fixed on the day it is paid, and Core MUST NOT net later events into a year's figures. Card payments MUST be kept apart, because the card processor reports them.

#### Scenario: A vendor without a tax identifier

- **WHEN** Finance records a payment to such a vendor
- **THEN** Core asks for the decision and records who made it

#### Scenario: A payment comes back in the next year

- **WHEN** a vendor returns in January part of a payment made in December
- **THEN** the figures of the earlier year stay as they were on the day of payment

### Requirement: Payees Abroad Are Screened Before Approval

The reference of the sanctions screening for a foreign payee or grantee MUST be recorded before the bill or grant is approved. The facts of a payee's Form W-8 MUST be kept. For a U.S.-dollar account held abroad, Core MUST keep the record of who could sign on it for five years.

#### Scenario: No screening reference

- **WHEN** a bill for a foreign payee has no screening reference
- **THEN** it cannot be approved

### Requirement: Organization Cards Clear Against Field Account Evidence

The ledger MUST read the organization card rows that Phase 21 imports, and MUST NOT keep a second card import or register. It holds a control account for each card account and the entries that clear it. A charge MUST wait in clearing until its expense is approved, and the result MUST be the same whether the statement or the approval arrives first. Each open item MUST be settled on its own merits at close. Charges after the last statement MUST be accrued at period end.

#### Scenario: An unrelated refund of the same amount

- **WHEN** card clearing holds a charge of 40.00 and an unrelated credit of 40.00
- **THEN** both stay open until each is settled

#### Scenario: A card statement is imported once

- **WHEN** staff have imported a card statement for Field Accounts
- **THEN** its rows are there for card clearing without another import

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

### Requirement: Promises To Give Are Journal Entries With A Workpaper

Until Phase 16 ships its pledge record, Finance MUST be able to record an unconditional U.S.-dollar promise as a journal entry with a workpaper, under the entity's policy. The ledger MUST NOT keep a pledge record or write on one in Giving. Whether to recognize a promise MUST be the books' decision and never Giving's. Core MUST NOT guess from a donor's name that a payment belongs to a promise. Cash given with a condition MUST be a liability until the condition is met or waived.

#### Scenario: A payment on a promise

- **WHEN** Giving posts a payment that Finance knows belongs to a recorded promise
- **THEN** Finance moves it to the receivable with one entry that names the payment
- **AND** revenue is counted once

### Requirement: Installments, Discounts And Decreases Of A Promise Follow Settled Rules

The time restriction implied by an installment MUST end when the installment falls due, unless the donor said otherwise. A discount MUST unwind by the effective-interest method, or by one that gives no materially different result, at the rate the entity's policy sets. A later decrease MUST be an expense or a loss.

#### Scenario: An installment falls due and is not yet paid

- **WHEN** an installment of a recorded promise falls due before the money arrives
- **THEN** its time restriction ends on the due date
- **AND** the release is due in that period, unless the promise is also restricted to
  a purpose that is not yet met

### Requirement: Gifts In Kind And Benefits Are Presented As The Standard Says

An entity's policy on non-cash gifts, and on benefits that a donor receives, MUST settle only how they are valued and which terms qualify. How they are presented is a rule of the accounting standard and MUST NOT be the entity's choice.

#### Scenario: An entity wants another presentation

- **WHEN** Finance asks to show gifts in kind in a way the standard does not allow
- **THEN** Core offers no setting for it

### Requirement: The Budget And The Asset List Post Nothing

The annual budget and the list of assets MUST NOT create journal entries. A person MUST approve a budget, and each revision is kept with its date.

#### Scenario: A budget is revised

- **WHEN** a person adopts a revised budget
- **THEN** the earlier version stays readable and no entry posts

### Requirement: Money Sent Abroad Is Booked In Dollars

A foreign amount MUST be kept beside the entry as evidence, in its own unit. An amount owed in another currency MUST be held, and a grant or promise fixed in one MUST be refused. A paid foreign invoice MUST post as a dollar bill for what the bank charged, plus any tax withheld, on the bank's own advice and with bank fees apart. A partner's report MUST NOT settle who bore a missing amount.

#### Scenario: A wire to a partner with a partial return

- **WHEN** 1,000.00 USD is sent to a partner in Japan, the bank debits 1,025.00,
  and the bank later credits 65.79
- **THEN** the debit settles the 1,000.00 and a 25.00 fee, and the yen figures are
  kept as evidence
- **AND** the 65.79 counts in dollars and is booked as the entity's policy says
- **AND** an amount missing between what was sent, received and returned stays
  unclassified until the agreement, or the organization's accountant or finance
  authority, says who bore it

### Requirement: Foreign Items Are Attested Before Statements Are Issued

When statements are issued, a person in Finance MUST attest that no foreign item affects them, or that together with other uncorrected differences the effect is immaterial, after any referral that the entity's policy requires.

#### Scenario: A small foreign item and other differences

- **WHEN** a foreign item is small alone and the policy asks for a referral when all
  uncorrected differences together pass an amount
- **THEN** the attestation counts them together
- **AND** nothing is issued before that referral has been answered

### Requirement: Reconciliation Is Exact

Nothing MAY reconcile by probability, post silently or be plugged. Core MAY propose a match. A finalized reconciliation MUST protect its balance: a posting that would change it is refused until the reconciliation is reopened, and that MUST be possible only while its period is not hard closed. Phase 20's Bank Match MUST NOT count as a reconciliation.

#### Scenario: A posting would change a reconciled balance

- **WHEN** an entry dated inside a finalized reconciliation would change its
  balance
- **THEN** Core refuses it and names the reconciliation

### Requirement: Bank Reconciliation Reads The Bank Evidence Core Already Has

The bank reconciliation of Native books MUST read the statement rows that Phase 20 imports as bank evidence, and MUST NOT add a second import or a second copy of those rows. It is a separate feature from Bank Match, which keeps its meaning.

#### Scenario: One file, two readers

- **WHEN** Finance imports a bank statement for an entity with Native books
- **THEN** Bank Match and the bank reconciliation both read its rows
- **AND** importing the same file again adds nothing

### Requirement: Soft And Hard Close Mean Different Things

A soft-closed period MUST take only reconciling and adjusting entries, each with a reason, from people with that specific permission, and the releases of source facts dated in it that such a person lets post. Until then such a release waits and Finance sees it. A soft close issues nothing final. A hard-closed period MUST take nothing. Periods MUST hard close in order.

#### Scenario: A gift arrives during the month-end review

- **WHEN** a gift dated in a soft-closed period reaches the books
- **THEN** its release waits, and Finance sees it
- **AND** it posts into that period once a person with that permission lets it

#### Scenario: An entry into a hard-closed period

- **WHEN** anyone or anything tries to post into a hard-closed period
- **THEN** it is refused

#### Scenario: Closing out of order

- **WHEN** Finance tries to hard close March while February is open
- **THEN** Core refuses

### Requirement: A Year Ends Without Closing Entries

The end of a year MUST NOT need closing entries. It follows once every period of the year is hard closed and up to date, the last one under the year's own rule.

#### Scenario: The last period closes

- **WHEN** the last period of a year hard closes and every earlier one is up to date
- **THEN** the year is closed and nobody writes a closing entry

### Requirement: A Hard Close Accounts For Every Source Fact

A hard close MUST account for every source fact dated in the period or earlier. Each one MUST be posted, moved to a named later period under the Correction Posting Policy, or excluded on evidence. Core MUST refuse the close otherwise and say why.

#### Scenario: A late gift races the close

- **WHEN** a gift dated in the period commits while the period is being closed
- **THEN** either the close counts it or the gift is a late fact
- **AND** it is never lost or counted twice, whichever commits first

### Requirement: A Hard Close Needs Every Due Release From Restriction

A hard close MUST be refused until every release from restriction that is due has been posted in this period or an earlier one, or a named person has recorded why not. A release is due once an expense in the period qualifies for it, an asset bought with the restricted money was placed in service, or its time has passed and nothing else is unmet.

#### Scenario: A due release was forgotten

- **WHEN** an expense in the period qualifies for a release that nobody posted
- **THEN** the close is refused until it is posted or a named person records why not

#### Scenario: A due date has passed

- **WHEN** a restriction waited only for a time, that time passed in the period and
  its release was not posted
- **THEN** the close is refused in the same way

#### Scenario: A vehicle bought with a restricted gift

- **WHEN** a vehicle that a restricted gift paid for was placed in service in the period
  and its release was not posted
- **THEN** the close is refused in the same way

### Requirement: A Hard Close Refuses Unfinished Work

A hard close MUST be refused, with the reason, while an earlier period is open or out of date, a subledger does not tie, an expense is unclassified, a cost pool is open, a restriction is overspent, an expense or asset has more released against it than its amount, an ended dispute or card clearing has a balance, a bank or card account is neither reconciled nor under an accepted exception, a board designation is untested, or a named person has not attested to what Core cannot count.

#### Scenario: Card clearing is not zero

- **WHEN** card clearing still holds an item at close
- **THEN** the close is refused and the item is shown

#### Scenario: An exception that the year does not allow

- **WHEN** a person with finance authority has accepted an unreconciled statement for a
  month, with a reason
- **THEN** that month can close
- **AND** the last period of the year cannot close on such an exception

#### Scenario: What Core cannot count

- **WHEN** Finance closes a period
- **THEN** a named person attests that pay runs, statements, assets placed in service,
  what an outside writer keeps and payments on promises are complete

### Requirement: What Exists Only In The Books Is Also Recorded Outside

Once the platform keeps its record outside the database, every entry that exists only in the books, and every opening, close, reopening and issued statement, MUST also be recorded there, so that they survive a restore. From then on a hard close MUST be refused while such an entry, or an earlier close or reopening, is not yet recorded there.

#### Scenario: An accrual is not yet recorded outside

- **WHEN** the platform keeps that record, and Finance closes a month whose manual
  accrual it does not hold yet
- **THEN** the close is refused and the accrual is named

#### Scenario: A statement is issued

- **WHEN** the platform keeps that record and Finance issues a statement
- **THEN** the outside record holds the statement and the close it came from

### Requirement: A Year Closes Only When Every Account Is Explained

A month MAY close with an unreconciled statement only if a person with finance authority accepts the exception with a reason. The last period of a year MUST NOT: it closes only when every bank and card account is explained to 0.00 up to the year end, the exceptions of earlier months included, with card charges after the last statement accrued. The only way round that MUST be an exception standard in the organization's confirmed accounting policy, and by default there is none.

#### Scenario: A year with one unexplained cent

- **WHEN** a bank account is off by 0.01 at year end and no exception standard is
  recorded
- **THEN** the last period does not hard close, and so the year does not close

#### Scenario: An exception from an earlier month is still open

- **WHEN** October closed on an accepted exception that nobody has explained since
- **THEN** the last period of the year cannot hard close

### Requirement: Competing Actions Never Both Win On Old Facts

When two actions compete, whichever completes second MUST see what the first one did. This holds for a posting against a close, a release against a transfer, two releases against one expense, and an import against a release, in either order. A limit on a balance MUST be tested on the entry's own date and on every later date.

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

Only a person with finance authority, giving a reason, MAY reopen a hard-closed period, and only in the current book. It MUST return to soft-closed unless that person is authorized to open it fully. No entry and no issued statement changes. That close and every later one MUST count as out of date until each is closed again in order.

#### Scenario: March is reopened in June

- **WHEN** a person reopens March after April and May were hard closed
- **THEN** March, April and May are out of date
- **AND** no statement can be issued from them until each is closed again in order

### Requirement: Late Facts Are Booked Openly

A fact that arrives after the hard close is a late fact, even if it was recorded earlier and only committed later. It MUST post only as the Correction Posting Policy allows, and never silently across a closed year. It MUST keep its true date, the date it was found and the date it was booked.

#### Scenario: A gift commits after the close

- **WHEN** a gift was recorded before the close and commits after it
- **THEN** it is a late fact and posts as the Correction Posting Policy says
- **AND** the entry shows its true date, when it was found and when it was booked

### Requirement: Immaterial Errors Are Booked In The Current Period

An error that the organization's accountant or finance authority judges immaterial to every year it touches MUST be booked openly in the current open period, linked to what it corrects, with the judgment and its reason recorded. A person MUST approve it. Core MUST NOT judge whether an error is material.

#### Scenario: A small error from last year

- **WHEN** a small error is found in a closed year, and the organization's finance
  authority judges it immaterial to every year it touches
- **THEN** it is booked in the current open period, names what it corrects and shows the
  judgment and its reason
- **AND** the closed year is not reopened and its statements are not issued again

### Requirement: Material Errors In Earlier Years Are Restated Or Adjust The Opening

A material error in an earlier year of the current Native book MUST be corrected in its own period, and that year's statements, and those of later years it changes, issued again as restated, with the originals kept. A material error from before the current book, former Native books included, MUST adjust the opening net assets of the current book on its own line, as neither activity nor cash flow. A person MUST approve either one. Where neither fits, statements MUST wait for a decision.

#### Scenario: Last year was wrong

- **WHEN** a material error is found in a closed year of the current book whose
  statements were issued
- **THEN** a person reopens that year, corrects it there and closes it again
- **AND** the statements are issued again as restated and the originals stay

#### Scenario: The year after it was issued as well

- **WHEN** a correction in one year changes the opening balances of a later year whose
  statements were issued
- **THEN** the later year's statements are issued again as restated too

#### Scenario: The error is older than the books

- **WHEN** a material error comes from before the Native books
- **THEN** it adjusts opening net assets and is neither activity nor cash flow
- **AND** where it changes cash, the cash flow statement starts from the adjusted
  opening cash, so that the statements still tie

#### Scenario: The error is in a former Native book

- **WHEN** an entity left Native books, came back with a new book, and finds a material
  error in the former one
- **THEN** the error adjusts the opening net assets of the current book
- **AND** the former book is neither reopened nor written

#### Scenario: Neither way fits

- **WHEN** a material error can be placed neither in a year of the current book nor
  before its opening
- **THEN** no statement it affects is issued until the organization's accountant or
  finance authority has decided

### Requirement: An Adjusted Opening Reopens The Years After It

When a material error from before the current book adjusts its opening net assets, each year of that book that is already closed MUST be reopened for it and its statements issued again as restated, with the originals kept.

#### Scenario: Two years have closed since the opening

- **WHEN** a material error from before the opening is found after two years of the
  current book have closed
- **THEN** a person reopens those years, the opening net assets of the book are adjusted,
  and both years close again in order
- **AND** their statements are issued again as restated

### Requirement: The Statements Tie To Each Other

Core MUST produce Financial Position, Activities, Functional Expenses, Cash Flows by the indirect method, and roll-forwards of net assets, Funds and restrictions, with liquidity. They MUST tie to each other to the cent. Cash given for long-lived assets or endowment MUST be shown as financing. A board package MAY add the budget and adopted notes and is never an issued statement.

#### Scenario: A year of sample activity

- **WHEN** the sample entity's year is closed
- **THEN** every total that appears in two statements is the same in both

### Requirement: Statements Are Issued Only From A Hard Close

A statement MUST be issued only from an up-to-date hard close with no open cost pool and no unsettled late fact. Everything else MUST say that it is a working report. A statement without notes, or where consolidation would apply, MUST NOT be called a complete GAAP set.

#### Scenario: A report from an open month

- **WHEN** Finance prints Activities for a month that is still open
- **THEN** the report says on its face that it is a working report

### Requirement: Cash Has One Definition

Core MUST count money at the processor, undeposited funds and payouts on their way as cash. If the organization's accounting policy does not accept that, Core MUST NOT issue Cash Flows or a complete set for that entity.

#### Scenario: A payout is on its way at year end

- **WHEN** a processor payout has left the processor and has not reached the bank at
  year end
- **THEN** Financial Position and Cash Flows both count it as cash

#### Scenario: The policy does not accept the definition

- **WHEN** an organization's policy does not accept what Core counts as cash
- **THEN** Core issues neither Cash Flows nor a complete set for that entity

### Requirement: An Issued Statement Never Changes

The original file of an issued statement MUST stay available, and Core MUST be able to work out its figures again exactly, also after accounts have been renamed. Each statement MUST cover one Legal Entity. A request that spans two entities' books MUST be refused before either is read.

#### Scenario: An issued statement is opened years later

- **WHEN** an authorized person opens a statement issued three years ago
- **THEN** they get the same file, byte for byte
- **AND** the figures worked out again from the books are the same

### Requirement: Outside Reviewers And Preparers Work From Exports

Core MUST offer exports for auditors that give the same result each time, and a yearly export of vendor payment and tax facts that only a person may run. Filing MUST stay outside Core. Core MUST NOT claim a service auditor's report, because it has none, so auditors test the exports. Auditors, treasurers and outside accountants work from exports until Phase 12 offers a group with no staff permissions.

#### Scenario: An auditor asks for the same export twice

- **WHEN** the same export of a closed year is run twice
- **THEN** both results are identical

### Requirement: People And Agents Use The Same Finance Commands

People and agents MUST use the same finance commands under the same checks, and every finance function MUST work with AI off. A person MUST be able to do everything that an agent may do. An explanation MUST take every number from a cited figure, never from a model. Text inside a document MUST NOT be treated as an instruction.

#### Scenario: AI is switched off

- **WHEN** a tenant has switched AI off
- **THEN** Finance can still record, reconcile, close and report

#### Scenario: An invoice contains instructions

- **WHEN** the text of an invoice says to approve and pay it
- **THEN** nothing is approved and the text is shown only as content

### Requirement: In This Release No Agent Posts To Native Books Without A Person

In the first release an agent MUST NOT post to Native books without a person, and Core MUST NOT offer an autonomous grant for it. For External books ADR-0240 MUST hold as accepted. A later change MAY open one routine kind of posting at a time, for one Legal Entity and one agent grant. It MUST NOT cover new vendors, payments out, policy, unclear matches, restriction judgments, close or reopen.

#### Scenario: Core posts the release of a gift

- **WHEN** Core posts a gift's release by the policy that people have confirmed
- **THEN** the entry posts straight away
- **AND** it is not recorded as the work of an agent

#### Scenario: An agent holds a Tier 3 grant

- **WHEN** an agent with an autonomous Tier 3 grant elsewhere tries to close a
  period of Native books
- **THEN** the close is prepared for a person and does not happen by itself

### Requirement: What An Agent May Do In The Books

An agent MAY read working reports and what blocks a close, explain a figure, preview a release, draft entries, bills and matching rules, propose bank matches, and list vendors with no Form W-9 on file. It MAY import a bank statement, attach evidence, send a bill for approval, and match a bank line where the source or a confirmed rule decides the match. Everything else that posts, closes or changes how the books are set up MUST be prepared for a person.

#### Scenario: An agent prepares a reconciliation

- **WHEN** an agent has matched every line of a statement by confirmed rules
- **THEN** a person finalizes the reconciliation

### Requirement: An Agent's Judgment Never Moves Money

Every field that an agent fills MUST say whether it came from the source, a rule or a judgment. Only a person MAY confirm a judgment, and an amount that rests on one MUST stay in the draft until then.

#### Scenario: An agent prepares an accrual

- **WHEN** an agent with a finance grant prepares an accrual
- **THEN** a person sees which fields came from the source, a rule or a judgment
- **AND** the person posts or rejects it

### Requirement: Some Finance Actions Belong To A Person

An agent MUST NOT vote on an approval, confirm accounting policy, switch on a matching rule, set an import mapping, adopt a budget or board designation, resolve parked work, decide how unclear donor terms are booked, post a release that needs judgment, adjust a prior period or attest to foreign items. Only a person MAY do these.

#### Scenario: An agent tries to adopt a budget

- **WHEN** an agent asks to adopt a budget that it drafted
- **THEN** Core refuses, whatever grant the agent holds

### Requirement: Four Actions Need Finance Authority

Moving an entity to or from Native books, approving an opening, reopening a hard-closed period and editing a vendor's bank or tax identity MUST each need a person with finance authority. An agent MAY prepare them for that person, except the vendor's tax identity.

#### Scenario: An agent tries to reopen a period

- **WHEN** an agent asks to reopen a hard-closed period
- **THEN** Core refuses, whatever grant the agent holds
- **AND** the agent may prepare the request for a person

### Requirement: Sensitive Changes Need Fresh Proof Of Identity

A person MUST have just proved their identity again before they change payout accounts, domains, roles, finance permissions or what agents may do, or export personal or tax data in bulk. An agent MUST NOT do any of these.

#### Scenario: A finance permission is widened

- **WHEN** a signed-in person changes a finance permission without fresh proof of
  identity
- **THEN** Core asks for that proof first

### Requirement: One Approver Is The Default

Native books MUST use the approval policy that Core keeps for its other finance work. An organization that has chosen nothing MUST get one authorized approver (`one_approver`), who can do each finance act alone. An organization MAY ask for two people, always or only above an amount. Whatever it chooses, every finance act MUST keep its reason, its confirmation and its audit record.

#### Scenario: A finance office of one

- **WHEN** the only finance person of an organization that has chosen nothing enters a
  bill, records its payment, reconciles the bank and closes the month
- **THEN** no step waits for a second person
- **AND** each step has a reason, a confirmation and an audit record

#### Scenario: An organization asks for two people

- **WHEN** an organization switches on two-person approval
- **THEN** Core shows beforehand which acts will need two people
- **AND** the change applies from then on and approves nothing that is already waiting

### Requirement: Which Acts Need Two People When An Organization Asks For Them

Where an organization asks for two people, different people MUST write an entry or bill and approve it, write a bill and record its payment, change a vendor's bank or tax details and record a payment to that vendor, handle a receivable and write it off, edit a restriction and release it, handle cash and review its reconciliation, prepare and accept a close, opening or statement, and write and approve an allocation or matching rule.

#### Scenario: One person enters and pays a bill

- **WHEN** an organization asks for two people, and the person who entered a bill tries
  to record its payment
- **THEN** Core refuses it, because someone else must record the payment

#### Scenario: A bill below the amount

- **WHEN** an organization asks for two people above 5,000.00 and one person enters and
  pays a bill of 300.00
- **THEN** no second person is needed

### Requirement: An Agent's Work Counts As Its Sponsor's

An agent's work MUST count as the work of its sponsor wherever two people are needed, and an agent MUST NOT vote on an approval.

#### Scenario: A sponsor approves the agent's bill

- **WHEN** an organization asks for two people, an agent prepared a bill, and its sponsor
  tries to approve it
- **THEN** Core refuses, because the bill counts as the sponsor's work

### Requirement: A Monthly Review May Stand For The Second Person

An organization that asks for two people MAY switch on a monthly review by a named person who does not keep the books. While no review is overdue, one person MAY then do both parts. The review is a setting of the organization, and Core MUST NOT require it.

#### Scenario: The review is overdue

- **WHEN** an organization uses the monthly review and it is overdue
- **THEN** the second person is needed again until the review is done

### Requirement: Three Rules Always Hold

Whatever an organization chooses, a person MUST NOT approve their own expense claim, a person MUST NOT widen their own permissions, and an agent MUST NOT count as the second person.

#### Scenario: A one-person team and its own claim

- **WHEN** the only finance person of an entity tries to approve their own expense claim
- **THEN** Core refuses it

#### Scenario: A person widens their own permission

- **WHEN** a person tries to give themselves a wider finance permission
- **THEN** Core refuses it, whatever the organization's approval policy says

### Requirement: A Finance Action And Its Audit Record Take Effect Together

Every finance action MUST take effect together with its audit record, or not at all. The record MUST name the person who acted and, where an agent prepared the work, the agent and its sponsor.

#### Scenario: The audit record cannot be written

- **WHEN** the audit record of a close cannot be written
- **THEN** the period does not close

### Requirement: Private Matters Stay Out Of The Books

A payment that member care funds MUST carry no care marker and no link back to care, and MUST be worded and handled like comparable confidential payments. Only the sealed care side MAY note which payment it was. The books MUST NOT show a tax identifier to an agent. Merging two CRM records MUST NOT touch a posted entry or wait for the ledger.

#### Scenario: Finance opens a payment funded by care

- **WHEN** Finance opens such a payment
- **THEN** nothing on the screen, in an export or in a search says that care was
  involved

#### Scenario: Two donor records are merged

- **WHEN** staff merge two records of one person
- **THEN** the merge completes and every posted entry is unchanged

### Requirement: The Books Never Tell Which Worker A Gift Was Toward

An answer, audit record, log line or error of the books MUST NOT tell which worker a gift was toward. This includes digests: if a person can read every other value of the text a digest covers, trying each worker finds the right one. Such a text MUST also hold a random value that nobody is given.

#### Scenario: Somebody tries each worker against the digest of an entry

- **WHEN** a person who may read the books builds the text of a posted entry once
  for each worker they can see, from everything they are shown
- **THEN** none of the digests matches the digest of the entry, also not the one for
  the worker the gift was toward

### Requirement: Restored Books Are Proved Whole Before They Post

Before restored books post, close, reopen, issue a statement or change, Core MUST check every posted entry against its source or, where the platform keeps one, the record outside the database. What only that record holds MUST count as missing. It MUST show that closed periods still refuse postings. If something is missing, or an open period was caught mid-work, that entity's Native accounting MUST wait for Finance and nothing else does. Restoring one tenant MUST NOT disturb another.

#### Scenario: An entry is missing after a restore

- **WHEN** the restored books lack an entry that the outside record holds
- **THEN** the books wait until Finance has settled it
- **AND** giving, receipts and Field Accounts go on

#### Scenario: A close is missing after a restore

- **WHEN** the outside record holds the close of March and a statement issued from
  it, and the restored books show March as open
- **THEN** Core names both, and until Finance has settled them the books take no
  posting, close, reopening, new statement or change of books

#### Scenario: A month was being closed

- **WHEN** the snapshot was taken while Finance was working in an open period
- **THEN** that entity's books wait until Finance has looked at the period

#### Scenario: Only the rehearsal has a gap

- **WHEN** a gap is found in shadow books
- **THEN** only the rehearsal stops

#### Scenario: One tenant is restored

- **WHEN** one tenant is restored beside others
- **THEN** the books of every other tenant stay as they were and keep working
