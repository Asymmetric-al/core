## AL-3702 automatic payouts after an instant payout

| Function                                                                                                                                                           | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.accounting_balance_shares(jsonb, bigint, boolean, bigint, jsonb)`                                                                                         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_before_payout(timestamp with time zone, text, text, timestamp with time zone, text)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_balance(uuid, uuid, uuid, text, date, uuid, jsonb, jsonb)`                                                                              | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_goes_by_balance(uuid, text, text, integer, jsonb)`                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_payout_window(uuid, uuid, date, private.settlement_components, boolean, private.settlement_components, boolean, uuid[], uuid[], jsonb, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366896_al3702_instant_payouts.sql` adds an overload that checks the amount available for an automatic payout before splitting it between Funds. It reads no rows. Review, release and the check after a restore use the same rule.

The second overload checks the movements of an exact list against earlier releases visible to the caller. Review also supplies the movements taken by balance in the current release. The four-argument function delegates to it with an empty list. Release sequence and position within the release keep later movements from changing a booked payout.

The invoker function `private.accounting_before_payout` compares two timestamps and applies the same tie rule for an advance and its funding. It reads no tables.

Two private readers also return the amount still due and its shares by Fund. The migration replaces each in the same transaction with its original arguments, owner and grants. It also updates `private.settlement_payout_composition`, `private.accounting_payout_candidate`, `private.accounting_payout_complete` and `private.accounting_payout_balance_holds` in place. Their privileges are unchanged. No role gains access to a table or a public command.
