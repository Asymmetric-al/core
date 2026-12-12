## AL-2681 WP8c2 bounded deferred payment events

| Function                                                  | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------- | -------- | -------------------------------------- |
| `private.claim_deferred_event(uuid,uuid,text)`            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.deferred_payment_task(uuid,uuid,uuid,text)`      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.stop_deferred_event(uuid,uuid,boolean)`          | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `public.money_due_work(integer)`                          | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.defer_payment_event(uuid,uuid,integer)`     | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.claim_deferred_refund(uuid,uuid)`           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.claim_deferred_dispute(uuid,uuid)`          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reduce_deferred_refund(uuid,uuid,integer)`  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270169010000_wp8c2_deferred_payment_wait.sql` keeps the worker and scheduler grants. The three helpers run under the entered tenant. The guard can also update `title`, `status` and `completed_at` on Mission Control tasks to group unmatched evidence and complete its task when a gift is staged. The existing staff decisions still require both actor and assignment. Only the new automatic match records a staged gift and donation without a staff actor.
