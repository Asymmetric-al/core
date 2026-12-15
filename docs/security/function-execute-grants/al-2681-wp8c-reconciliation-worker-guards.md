## AL-2681 WP8c reconciliation worker guards

| Function                                                                                  | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.parked_case_snapshot(uuid,uuid,text,boolean)`                                    | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270203010000_al2681_reconciliation_worker_guards.sql` replaces both `SECURITY INVOKER` helpers whole: `private.parked_case_snapshot` refuses snapshot adoption when a `payment_intent.canceled` event is recorded for the payment, and `private.compare_bound_reversal` hides a deferred reversal event only while it still has ordinary attempts left and is not `needs_review` or `awaiting_stage`. Both functions keep their owner (`postgres`), `INVOKER` security mode, volatility and parallel marks, empty `search_path`, and `EXECUTE` grantees (`postgres` and `tenant_guard`); `PUBLIC`, `anon`, `authenticated`, and `service_role` hold no `EXECUTE` on either function. The grants are unchanged.

The rollback `rollback_20270203010000_al2681_reconciliation_worker_guards.sql` restores both previous bodies with the same owner, marks, and grants, and keeps every case, resolution, and audit row.
