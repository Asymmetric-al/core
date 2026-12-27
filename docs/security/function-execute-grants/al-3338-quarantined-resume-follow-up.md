## AL-3338 Follow-ups for quarantined monthly gifts

| Function                                     | Security | EXECUTE grantees (exact) |
| -------------------------------------------- | -------- | ------------------------ |
| `private.refresh_task_attention(uuid, uuid)` | INVOKER  | `postgres` (owner)       |
| `private.monthly_task_attention_changed()`   | DEFINER  | `postgres` (owner)       |

Migration `20270357366577_al3338_quarantined_resume_follow_up.sql` replaces both functions in place. The summary reads the cohort holding the linked pause and checks its latest refused restart. A card or provider refusal retains the payment instructions. Changes to quarantine and new restart refusals refresh the open Follow-up through the existing monthly handler. The migration and rollback preserve both owners, search paths and grants.
