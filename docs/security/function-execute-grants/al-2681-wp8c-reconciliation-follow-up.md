## AL-2681 WP8c reconciliation follow-up

| Function                                                                                               | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamp with time zone)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamp with time zone,boolean,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.money_apply_payment_event(uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270190010000_al2681_reconciliation_follow_up.sql` replaces the two comparison helpers whole and edits the other two functions in place. The refund and dispute comparison refuses a listed item with no creation time. It is no longer held back by a reversal event the worker will not process again, or by an event about another refund or dispute. It compares a local refund still pending and no longer treats a released reservation as known. The payment comparison leaves out a gift adopted from provider evidence. Dismissing or adopting a reconciliation case accepts only a signed event of the case's own PaymentIntent. A signed cancel after a snapshot adoption opens a contradiction case. Each function keeps its owner, security, search path and grantees. Each helper still revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name. Down restores the previous bodies and keeps every case, resolution and audit row.
