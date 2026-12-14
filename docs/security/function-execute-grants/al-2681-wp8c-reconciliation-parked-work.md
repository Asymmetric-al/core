## AL-2681 WP8c reconciliation and parked work

| Function                                                                                               | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `compare_provider_reversals(uuid,jsonb)`                                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamp with time zone)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamp with time zone,boolean,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text)`                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_case_snapshot(uuid,uuid,text,boolean)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_work_page(uuid,timestamp with time zone,uuid,integer)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.reconciliation_invariants(uuid,uuid[])`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.compare_provider_payments(uuid,uuid,jsonb)`                                              | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.compare_provider_reversals(uuid,uuid,jsonb)`                                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.money_apply_payment_event(uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.run_local_giving_reconciliation(uuid,uuid)`                                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270179010000_al2681_reconciliation_and_parked_work.sql` adds the test-mode refund and dispute comparison. The guard function enters the account's organization first, then compares one listed page with the confirmed local refunds and disputes. It opens at most one reconciliation case and one task for each provider object and kind, and writes no money row. Its wrapper answers `unknown_anchor` for an account it cannot find. Each new `private` helper revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name and grants only `tenant_guard`. The migration edits the six existing functions in place. Each keeps its owner, security and grantees: payments comparison records a complete listing's absent PaymentIntents; the parked queue and its resolution take reconciliation cases; a contradiction opens a case; a reconciliation run is recorded. Down drops the new functions, restores the six predecessor bodies and keeps every case and run row.
