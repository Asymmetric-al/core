## AL-3702 payouts that name no gifts are shared by what each Fund had at the processor

| Function                                                                                                                                                           | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.accounting_payout_balance_closed()`                                                                                                                       | INVOKER  | `postgres` (owner)                 |
| `private.accounting_payout_balance_holds(private.accounting_posting_intents, bigint, boolean)`                                                                     | INVOKER  | `postgres` (owner)                 |
| `private.accounting_payout_counted_closed()`                                                                                                                       | INVOKER  | `postgres` (owner)                 |
| `private.accounting_balance_shares(jsonb, bigint, boolean)`                                                                                                        | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_balance(uuid, uuid, uuid, text, date, uuid, jsonb, jsonb)`                                                                              | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_balance_text(private.accounting_posting_intents)`                                                                                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_counted_sha256(jsonb)`                                                                                                                  | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_from_the_opening(private.accounting_posting_intents)`                                                                                   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_goes_by_balance(uuid, text, text, integer)`                                                                                             | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_members(uuid, uuid, uuid, text, integer, date, uuid, text[])`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_window(uuid, uuid, date, private.settlement_components, boolean, private.settlement_components, boolean, uuid[], uuid[], jsonb, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.settlement_payout_composition(uuid, uuid, text, integer, text, integer, text[])`                                                                          | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_members(uuid, uuid, uuid, text, integer, date, uuid)`                                                                                   | INVOKER  | none (dropped)                     |
| `private.settlement_payout_composition(uuid, uuid, text, integer, text, integer)`                                                                                  | DEFINER  | none (dropped)                     |

Migration `20270357366892_al3702_payouts_by_balance.sql`. No command is new and none changes its arguments: `read_accounting_payout_review` and `create_accounting_release` still ask for the same rights first.

Two readers of a payout's movements get one more argument that has a default, the movements to judge in place of a kept list. They are created with it, and their older form is dropped, in one transaction. `private.settlement_payout_composition` was a definer before, because the guard may not read what a gift line names. It keeps its owner and its grantees, refuses any organization but the one entered, and finds the named movements only in the account of that organization. Its new form and `private.accounting_payout_members` don't compile their query any more, which took longer than the query.

The guard works out what each Fund had at the processor from rows that it reads with its own rights. `private.accounting_payout_balance_holds` stays with `postgres`, for the check after a restore. So do the two trigger functions, which run as their caller.

The new tables `private.accounting_payout_balances` and `private.accounting_payout_counted` have forced row security. The guard may read and add rows of the organization it entered; no other role holds a right, the service role included. For every role, a row that is there never changes and is never removed, and one can be added only in the transaction that books its payout.

It replaces these functions with the same owner, mode and grantees: `private.accounting_opening_rest`, `private.accounting_payout_candidate`, `private.accounting_payout_complete`, `private.accounting_payout_content`, `private.accounting_store_payout`, `private.close_payouts`, `private.native_book_guards` and `private.native_payout_intent_holds`.

No other table's grants change. No answer names a donor or a gift: the review adds only how much the processor held in the books when the payout left, and by which rule it was shared.
