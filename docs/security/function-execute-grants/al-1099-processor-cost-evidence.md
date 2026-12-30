## AL-1099 processor cost evidence

| Function                                                       | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.settlement_processor_costs(uuid, text[])`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_cost_evidence(uuid, text, integer)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_payout(uuid, uuid, text, text, integer)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366698_al1099_processor_cost_evidence.sql` reads what the payment processor charged from the evidence Core already holds. The reader requires an entered tenant and uses the existing settlement account, payout and component policies. Its only scope is the named account and requested component IDs. Each result identifies the provider observation it used. It writes no accounting records and gives no caller a new route to them.

The existing payout command still requires `accounting.view` and access to the legal entity. The new part of its answer contains counts and a signed total when the entire payout is supported. It exposes no independent transaction references. The rollback restores the prior command and drops the private readers. It leaves all observations in place.

If the balance disagrees about a return, the payout can still add up while its processor cost remains unknown. Even a fee-free observation counts as unclassified while the return is pending. Once the provider confirms the fee-free return, it contributes zero to the total.
