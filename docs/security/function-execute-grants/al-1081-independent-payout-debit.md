## AL-1081 independent payout debit

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.keep_payout_members(uuid, uuid, text, jsonb, timestamptz)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_settlement_balance_page(private.settlement_accounts, jsonb, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_settlement_components(uuid, uuid, jsonb, text)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_settlement_observations(uuid, uuid, jsonb, text, boolean)`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_settlement_snapshot(uuid, uuid, text, text[], integer, timestamptz)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_debit_ids(uuid)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_debit_request(uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_listed_component(uuid, text, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_next_read(uuid)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_composition(uuid, uuid, text, integer, text, integer)`                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payouts_to_list(uuid, jsonb)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_snapshot_stale(uuid, text)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_snapshot_stale(uuid, text, jsonb)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_payout(uuid, uuid, text, text, integer)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_settlement_page(uuid, uuid, uuid, jsonb)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366724_al1081_independent_payout_debit.sql` adds
`keep_settlement_balance_page`, `settlement_debit_request`,
`keep_settlement_observations`, `settlement_listed_component`, `settlement_debit_ids`
and a three-argument `settlement_snapshot_stale`. The scheduler collects the
account’s currently named debits once and passes them to each snapshot check.
The existing functions retain their owners and grants. Only the latest independent
balance observation can prove the debit. For an older missing debit, the worker
can retrieve the named transaction separately on the first page. The page
command checks the request against the locked account before storing evidence.

The worker records immutable balance pages. A pass with repeated movements
cannot confirm a new or disputed debit. The list writer checks the same
request as the scheduler and records each separate response in
`private.settlement_debit_reads`, including an unchanged component.
The receipt records the request ID when available, the observed digest
and the payout and component revisions for the attempt. It can exist
without a complete list. It grants no authority to settle the payout.

Each payout list retains its own corrections under `listed_for`. A payout
that names a transaction as its transfer keeps that transaction out of other
payouts’ totals, even if a list calls it a fee. The snapshot records this
exclusion in `declared_debit`. Confirmation still requires an independent
observation. An unchanged mismatch remains visible through a status update
when a subsequent lookup returns no debit.

A return named by a failed payout can move money into another payout.
The snapshot pins that declaration in `declared_return`. A later declaration
invalidates the earlier snapshot for that account. When the provider calls
the return a charge, the payout still includes its net once as unclassified
money. The transaction keeps its raw amount, fee and net. It identifies no
gift, Fund or processor cost.

When two balance pages disagree about a return, the latest page carries
the disputed ID in `pending_returns`. The comparison uses the same revisions
as the balance reader, including the breakdown of fees even when they offset
one another. Both the payout and cost readers
withhold attribution until a complete pass with distinct transaction IDs
includes the movement. An omission leaves the hold in place. If a lookup
disagrees with the only page, other revised returns on that page stay on
hold too. A balance
read that started before the upgrade can leave an observation without a
page record. A conflicting observation still triggers the hold. The older
observation cannot prove a transfer on its own.

A possible payment failure still withholds the matching gift while its
transaction is in dispute. This includes a failed charge that only a
completed payout list identifies. A partial list cannot establish that
identity. If a failure first names only the charge, a conflicting page
that names another payment for the same charge cannot release the gift.
This holds while the read is unfinished and when a duplicate page omits
both identifiers. Only a completed read can replace the earlier identity
or clear the way for a paid retry.
The reader counts that failure once per charge until a clean balance
pass resolves it. When that pass names only the charge, the reader can
reuse an earlier payment ID only if a completed read confirmed that
revision. Reversing the order of the disputed pages changes nothing.
A dispute shares the payment reference but
cannot establish a failed charge. An unresolved failure cannot clear
the way for a paid retry. A payout declaring the transaction as its return
does not settle the disagreement. A current debit still excludes it from
the payout list.

Once a disputed movement is older than the three-day overlap, the first
balance page can request one separate lookup on the same connected account.
The database chooses the next ID in turn, records the attempt in
`requested_return` and checks the response against the locked account.
An unanswered lookup leaves the hold in place and gives the next ID a turn.
A valid answer pins the revision, digest and request ID in `checked_return`.
Every page must finish and the list must contain distinct IDs. For a lookup
dated before the window, no page may place that ID inside it. For a lookup
dated inside the window, a page must report the same revision. A disagreement
keeps the hold and prevents this pass from establishing a balance window.
The lookup adds no list item and cannot prove window coverage. A current return claim or
a disagreement with the payout list still prevents attribution. In
particular, a matching net does not resolve a disagreement over the
gross gift or fee. The net stays in the payout once, outside the Fund
and fee totals, until the two readings agree.

The payout stays eligible for another list read outside the overlap if
the cost evidence differs, including the fee breakdown, source ID,
creation or availability date and exchange rate. A missing expansion
alone cannot keep a payout in that queue indefinitely.

A matching balance confirmation leaves the listed member current. A
disagreement pins both revisions so repeated reads preserve the same
snapshot. Fund attribution uses completed lists and prefers independent
evidence. Each historical list revision used as evidence must belong to a
completed snapshot. A partial retry cannot replace a reversal. If two current
lists name different payments for one movement, both claims count when
checking for repeat credits. Read order cannot decide which gift receives
credit. While the lists disagree on the identity of a reversal, it has no
contribution link and neither candidate receives a Fund credit. A partial
copy that omits one identifier adds no claim of its own.

`read_payout` checks the continuation against the same snapshot and per-transaction
Fund shares it returns. A change to attribution or a legacy cursor returns
`list_changed` so the reader starts again. Bank observations remain independent.

Migration `20270357366725_al1081_validate_snapshot_balance.sql` validates the
same-tenant key for that balance revision in a separate transaction. It changes
no grants.
