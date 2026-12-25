## AL-3702 a refund total without a list ends by itself

| Function                                           | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------- | -------- | ---------------------------------- |
| `private.finish_refund_totals(uuid, uuid, uuid)`   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.follow_refund_totals()`                   | INVOKER  | `postgres` (owner)                 |
| `private.message_told_earlier(uuid, uuid, uuid)`   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_explained(uuid, uuid, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_fit(uuid, uuid, uuid)`       | INVOKER  | `postgres` (owner)                 |
| `private.refund_total_known(uuid, uuid, uuid)`     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_readings(uuid, uuid, uuid)`  | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357387500_al3702_refund_totals.sql` lets Giving end a refund total of the payment provider that comes without its refunds. `private.refund_total_explained` is the rule: the refunds a message had called paid by the second of the total add up to it exactly, or a later total of the same charge that is explained isn't lower. `tenant_guard.reduce_deferred_refund` asks it under its lock on the payment.

The trigger `follow_refund_totals` on `private.gift_refunds` runs with the rights of the writer. It ends the open totals of the gift that a refund explains now. When a refund failed, it puts an ended total back on the list that nothing explains any more. What a person decided before stays in `public.parked_provider_resolutions`.

`private.refund_total_fit` is for a person only. It names the known refunds that add up to a total, whatever became of them. `private.stopped_provider_message`, which runs as its owner, offers such a total to be settled after a look at the provider. Giving never uses it.

`private.stopped_provider_message`, `private.parked_work_page`, `private.apply_refund_evidence` and `tenant_guard.reduce_deferred_refund` are replaced. Each keeps its signature, owner, grants and search path. `apply_refund_evidence` now keeps the earliest message that called a refund paid, not the first to arrive; `private.message_told_earlier` compares two.
