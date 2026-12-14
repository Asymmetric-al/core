## AL-2681 WP8c reconciliation recovery

| Function                                                                                               | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text)`                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamp with time zone)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamp with time zone)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamp with time zone,boolean,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.money_apply_payment_event(uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.compare_provider_reversals(uuid,uuid,jsonb)`                                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270198010000_al2681_reconciliation_recovery.sql` replaces three comparison helpers whole and edits the other four functions in place. A refund attempt finalized as failed or canceled no longer hides a refund the provider lists as succeeded. Each refund and dispute keeps its own open case under a new open-case index, and a dismissed comparison case holds while the provider lists the same status, amount and currency. A complete payment pass marks the account's refund and dispute passes due. A late processing or payment_failed event after a snapshot adoption is stale. A snapshot adoption takes the account row for update, so it and an event write of the same account wait for each other. A reversal page names the cursor it continues from. Each function keeps its owner, security, search path and grantees. Each helper still revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name. Down restores the previous bodies and the previous open-case index and keeps every case, resolution, audit and pass row.
