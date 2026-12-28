## AL-3338 Follow-ups for quarantined monthly gifts

| Function                                     | Security | EXECUTE grantees (exact) |
| -------------------------------------------- | -------- | ------------------------ |
| `private.refresh_task_attention(uuid, uuid)` | INVOKER  | `postgres` (owner)       |
| `private.monthly_task_attention_changed()`   | DEFINER  | `postgres` (owner)       |

Migration `20270357366572_al3338_quarantined_resume_follow_up.sql` replaces both functions in place. The summary reads the cohort holding the linked pause. An automatic retry reuses its original operation, so the time of the refusal determines which instructions staff see. A card or provider refusal retains the payment instructions until a later restart is refused or parked because the cohort cannot resume. Changes to quarantine also refresh the open Follow-up. The migration and rollback preserve both owners, search paths and grants.
