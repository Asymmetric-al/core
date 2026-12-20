## AL-3339 ISM-31 payment account and receipt task attention

| Function                                    | Security | EXECUTE grantees (exact) |
| ------------------------------------------- | -------- | ------------------------ |
| `private.refresh_task_attention(uuid,uuid)` | INVOKER  | `postgres` (owner)       |
| `private.task_attention_changed()`          | DEFINER  | `postgres` (owner)       |

Migration `20270261010000_al3339_ism31_task_attention.sql` projects the system tasks `payment_account_disconnected`, `payment_account_restricted` and `receipt_failed` into existing Needs Attention rows. Only triggers on task, task-link, payment-account-binding and receipt-resend dispatch writes call the projection, with the changed row's tenant. It writes fixed guidance and, for a receipt, the contribution id when Contributions can open it; no task description is copied. The attention read policy shows payment account items only to holders of `payments.manage_account`; receipt items stay ordinary follow-ups that all staff read. No table grant changes. `rollback_20270261010000_al3339_ism31_task_attention.sql` deletes the projected rows before it restores the earlier policy.
