# ADR-0090: Live Field Account balances, transparent reversals, and independent payment truth

**Status:** Accepted (founder ruling, Phase 21 grill session — D1; amended 2026-11-30 by founder ruling;
amended 2026-12-22 by [ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md))

Phase 21 maintains **one live organization-controlled Field Account balance** per
Support Assignment and ISO currency rather than holding approved gifts in a
separate provisional bucket until a monthly Finance close. As soon as an
eligible monetary gift hits and is approved (card/wallet succeeds, ACH clears,
staff posts an offline gift batch, or a D21 noncash proceeds manifest is
finalized), it appends an immutable balanced Gross Support Allocation occurrence
that credits the live Field Account balance immediately. Refunds, chargebacks,
ACH returns, bounced checks/NSF, voids, and write-offs post immediately as
clearly labeled **Gift reversal** occurrences that reduce the balance
transparently without erasing the original gift (while keeping raw bank/gateway
error details staff-only). Administrative assessments (when enabled), approved
expenses, reallocations, and compensation/payout transfers appear as separate,
clearly labeled append-only entries on that same account.

Monthly (default) or biweekly **Support Cycle Closes** remain an immutable
period bookkeeping, integrity-manifest, assessment-period, and statement lock
for Finance rather than a gate that holds approved gifts out of the missionary's
live balance. _(Dated history, superseded 2026-11-30: the original 2026-07-28 D1
ruling held open-cycle gifts as provisional activity outside a separate
"Finance-confirmed Field Account Balance" until Support Cycle Close.)_

The organization-owned Field Account remains an append-only operational
allocation subledger; it is not a worker-owned wallet or withdrawable balance.
The Legal Entity's books of record remain authoritative for the books
_(amended 2026-12-22 by ADR-0246; before, "QBO or Xero")_; and the tenant's external
payroll or accounts-payable process remains authoritative for payment execution.
Asym may record exact plans, handoffs, evidence, and derived progress, but it
does not move money, run payroll, or let accounting-provider balances overwrite
Field Account truth.

One report-first experience preserves distinct Expense Claims, policy
decisions, Approved Expense Snapshots, Reimbursement Obligations, Field Account
Funding Coverage, External Payment Occurrences, and accounting-ready handoffs.
Approval is not payment, funding coverage is not liability, and an insufficient
Field Account balance cannot automatically erase or relabel an already
established obligation. When a current Support Workspace Publication Profile
Version authorizes missionary balance publication, the single live support
account balance is source-labelled and dated (with no provisional-vs-confirmed
split); omitting that publication never changes the underlying finance truth,
close, history, or finance access. `Paid` requires payment evidence. Closed
cycles, approved snapshots, obligations, payments, and corrections are immutable
and linked through append-only succession.

**Phase 21 D23 precision amendment (2026-08-01).** D23 expense-effect
candidates enter a Support Cycle only as pre-admitted normalized occurrences at
or below the captured close cursor. A first qualification observed after a
prior cycle closes is a new late-admitted occurrence in the next permitted
cycle, not a correction of an effect that never existed; only a later source
change to an admitted root is a correction. The exact approved item/split and
its balanced effect group is the atomic unit, so one blocked slice does not hold
unrelated work. Claim, obligation, payment, D23 support-balance inclusion,
Phase 20 accounting, and final provider truth remain independently labelled.
