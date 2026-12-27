## AL-3702 a refund total without a list ends by itself

| Function                                                 | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------- | -------- | ---------------------------------- |
| `private.finish_refund_totals(uuid, uuid, uuid)`         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.follow_refund_totals()`                         | INVOKER  | `postgres` (owner)                 |
| `private.keep_earliest_failure(uuid, uuid, uuid, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.later_refund_totals(uuid, uuid)`                | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.message_told_earlier(uuid, uuid, uuid)`         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_explained(uuid, uuid, uuid)`       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_fit(uuid, uuid, uuid)`             | INVOKER  | `postgres` (owner)                 |
| `private.refund_total_known(uuid, uuid, uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_total_readings(uuid, uuid, uuid)`        | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366581_al3702_refund_totals.sql` lets Giving end a refund total of the payment provider that comes without its refunds. `private.refund_total_explained` is the rule: the refunds that count as paid by the second of the total add up to it exactly, or a later total of the same charge that is explained isn't lower. `tenant_guard.reduce_deferred_refund` asks it under its lock on the payment. A refund counts as paid by a total when a message called it paid by the second of the total. A message one second later also counts when the refund itself was made by then.

The trigger `follow_refund_totals` on `private.gift_refunds` runs with the rights of the writer. It ends the open totals of the gift that a refund explains now. The reducer does the same after each refund message it finishes. When a refund failed, or an earlier message about its failure arrives, the trigger puts an ended total back on the list that nothing explains any more. What a person decided before stays in `public.parked_provider_resolutions`.

`private.later_refund_totals` finds the later totals of one charge. It runs as its owner because row security keeps the comparison of the charge's ID out of the index `stripe_connect_events_reversal_messages_idx`, so that `tenant_guard` would read every message of the organization. It refuses an organization other than the one entered, and answers only the IDs of messages.

`private.refund_total_fit` is for a person only. It names the known refunds that add up to a total, whatever became of them, and the other known refunds of the payment, which the total doesn't count. `private.stopped_provider_message`, which runs as its owner, offers such a total to be settled after a look at the provider. Giving never uses it.

`private.stopped_provider_message`, `private.parked_work_page`, `private.apply_refund_evidence`, `private.decide_provider_message` and `tenant_guard.reduce_deferred_refund` are replaced. Each keeps its signature, owner, grants and search path. `apply_refund_evidence` now keeps the earliest message that called a refund paid, not the first to arrive; `private.message_told_earlier` compares two. It keeps the earliest message that called a refund failed or canceled the same way, in the new column `private.gift_refunds.earliest_failure_event_id`. The column adds no grant. `private.keep_earliest_failure` writes it, also when a person settles a failure message as already recorded in `decide_provider_message`.
