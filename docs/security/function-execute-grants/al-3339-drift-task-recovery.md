## AL-3339 ISM-21f drift task recovery

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.reconcile_payment_account(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |

`20270357366460_al3339_drift_task_recovery.sql` completes an open system `payment_account_drift` task when a known card capability maps to the binding's status. A task assigned to a person or queue, already in progress or recording a permanent loss stays as it is. The owner, mode, grants and answers do not change.
