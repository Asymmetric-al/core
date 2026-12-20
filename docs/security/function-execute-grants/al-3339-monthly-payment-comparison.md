## AL-3339 Monthly payment comparison

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.is_monthly_payment(uuid, text, boolean, text)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_bound_payment(uuid, uuid, text, uuid, uuid, jsonb, timestamptz)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_case_snapshot(uuid, uuid, text, boolean)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_item_evidence(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_payment_outcome(uuid, uuid, integer)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270312010000_al3339_monthly_payment_comparison.sql` checks account, mode and tenant against local monthly invoices. A reference directs a listed payment to missing-effect review and prevents one-time adoption. The invoice reducer still requires its own evidence. Only `tenant_guard` can select or insert listing references under forced tenant RLS. Each reference links a payment identifier to the local invoice row. A later delivery can omit that reference. The rollback restores five prior function bodies and drops the private predicate and empty table. Once a reference is recorded, repair forward to preserve it.
