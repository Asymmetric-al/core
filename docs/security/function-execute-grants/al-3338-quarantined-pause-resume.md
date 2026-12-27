## AL-3338 quarantined recurring gift pause resume

| Function                                                              | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.look_at_recurring_pause(uuid, uuid)`                         | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_resume_task(uuid, uuid, uuid, text)`               | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_schedule_facts(uuid, uuid, date)`                  | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`                | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)` | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357366573_al3338_quarantined_recurring_pause.sql` replaces five function bodies in place without changing their signatures, marks, owners or EXECUTE grants. When quarantine blocks an automatic restart, the refusal, schedule and Mission Control task identify the quarantine. If the last restart failed for a card or provider reason, the next scheduled check preserves that reason. A donor-requested restart can supply the latest refusal but remains ineligible for automatic retry.

An automatic retry reuses its operation. Its stored result keeps the previous refusal time for ordering. Neither the claim nor the result replay returns that timestamp. The schedule takes a later provider answer into account even when the operation has an earlier sequence number. When quarantine leaves a request unsent or its outcome unknown, the task asks staff to check the subscription. A paid invoice alone cannot establish whether future collection resumed.
