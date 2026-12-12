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

The guard also reads `public.staged_gifts.created_at` to check an expired claim made before the stage flag existed. Both old workers recorded a 120-second lease. The claim generation must match. A later stage start or a later `processed_at` on the successful event that created this exact stage proves it was unavailable at claim time. Both timestamps precede commit. The original deferral and payment processing serialized on the same account. An exact creator recorded after deferral can still be uncommitted when the old worker claims the event. At the exact attempt limit, allow one recovery in this ambiguous case even if the stage was already visible. An unrelated observation, a later edit or a binding alone cannot authorize recovery. An explicit stage flag takes precedence. A lost recovery still ends in review.

New evidence for an unresolved case gets a live task even if staff completed the previous one. The old links and decisions remain history. A match through either task closes the current case and live follow-up. If the intake arrives between a claim and reduction, the refund or dispute reducer attaches under the intake lock. A charge records the refund IDs actually reinstated, including an empty list if there were no credits. A retry retains accepted credits. A historical net amount alone cannot prove that a particular refund was reinstated. Both reducers release the shared posting barrier for a recovered first failure only after all other evidence settles.
