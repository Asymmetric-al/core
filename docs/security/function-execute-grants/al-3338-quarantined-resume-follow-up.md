## AL-3338 Follow-ups for quarantined monthly gifts

| Function                                     | Security | EXECUTE grantees (exact) |
| -------------------------------------------- | -------- | ------------------------ |
| `private.refresh_task_attention(uuid, uuid)` | INVOKER  | `postgres` (owner)       |
| `private.monthly_task_attention_changed()`   | DEFINER  | `postgres` (owner)       |

Migration `20270357366400_al3338_quarantined_resume_follow_up.sql` replaces both functions in place. The summary reads the cohort holding the linked pause. Entering or leaving quarantine refreshes the open Follow-up even when the private task description has not changed. The trigger uses the existing monthly handler. The migration and rollback preserve both owners, search paths and grants.
