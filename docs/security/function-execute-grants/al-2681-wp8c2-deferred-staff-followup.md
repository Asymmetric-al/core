## AL-2681 WP8c2 deferred payment staff follow-up

| Function                                                        | Security | EXECUTE grantees (exact) |
| --------------------------------------------------------------- | -------- | ------------------------ |
| `private.refresh_deferred_payment_attention(uuid,uuid,boolean)` | INVOKER  | `postgres` (owner)       |
| `private.deferred_payment_attention_changed()`                  | DEFINER  | `postgres` (owner)       |

Migration `20270170010000_wp8c2_deferred_staff_followup.sql` projects deferred payment tasks into existing Needs Attention rows. Task and link writes identify the task directly. A dispute change or a change in contribution visibility uses the same tenant's indexed event or donation links to refresh active work. The helper reads accepted payment facts and emits fixed guidance and an optional contribution ID. Only finance reviewers and tenant administrators can read the projected instructions. No table grant changes.
