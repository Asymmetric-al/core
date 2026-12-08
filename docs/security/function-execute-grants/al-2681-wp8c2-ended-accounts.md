## AL-2681 WP8c2 ended accounts

| Function                                                                                 | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `ended_payment_comparison(uuid,jsonb)`                                                   | INVOKER  | `postgres` (owner), `service_role`     |
| `money_due_work(integer)`                                                                | INVOKER  | `postgres` (owner), `service_role`     |
| `private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.ended_payment_finance_task(uuid,uuid,uuid,text,uuid)`                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.unresolved_ended_payments(uuid,uuid,text,integer)`                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.compare_provider_payments(uuid,uuid,jsonb)`                                | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.ended_payment_comparison(uuid,uuid,jsonb)`                                 | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.reconcile_payment_account(uuid,uuid,jsonb)`                                | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270126020000_wp8c2_ended_accounts.sql` lets the payment worker compare one frozen binding and record a finance handoff. Down revokes its ended-account calls and preserves the cursor and evidence.
