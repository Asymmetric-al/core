## AL-3339 ISM-21f drift task recovery

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.reconcile_payment_account(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |

`20270357369000_al3339_drift_task_recovery.sql` patches this function so that a reading that matches the binding completes the binding's open `payment_account_drift` task. A task that staff have taken or that records a permanent loss stays as it is. The owner, mode, grants and answers do not change.
