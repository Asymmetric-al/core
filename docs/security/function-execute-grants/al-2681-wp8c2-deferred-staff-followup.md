## AL-2681 WP8c2 deferred payment staff follow-up

| Function                                                        | Security | EXECUTE grantees (exact) |
| --------------------------------------------------------------- | -------- | ------------------------ |
| `private.refresh_deferred_payment_attention(uuid,uuid,boolean)` | INVOKER  | `postgres` (owner)       |
| `private.deferred_payment_attention_changed()`                  | DEFINER  | `postgres` (owner)       |

Migration `20270170010000_wp8c2_deferred_staff_followup.sql` projects deferred payment tasks into existing Needs Attention rows. Task and link writes identify the task directly. A dispute change or a change in contribution visibility uses the same tenant's indexed event or donation links to refresh active work. The helper reads accepted payment facts and emits fixed guidance and an optional contribution ID. Only finance reviewers and tenant administrators can read the projected instructions. No table grant changes.

The trigger installation commits before `20270170020000_wp8c2_reconcile_deferred_followups.sql` refreshes existing work. The reconciliation runs all refreshes in a single transaction in tenant and task order, rereading each task. If interrupted, the transaction rolls back and rerunning the pending migration restarts the idempotent reconciliation without replacing identities or undoing staff decisions. New dispute decisions refresh the tasks linked to both the old and new events. Explicit reopening keeps the last active row even when its key predates the current format.
