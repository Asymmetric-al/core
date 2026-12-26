## AL-3338 quarantined recurring gift pause resume

| Function                                                | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------- | -------- | -------------------------------------- |
| `private.look_at_recurring_pause(uuid, uuid)`           | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_resume_task(uuid, uuid, uuid, text)` | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_schedule_facts(uuid, uuid, date)`    | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`  | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357365900_al3338_quarantined_recurring_pause.sql` replaces the four function bodies in place without changing their signatures, marks, owners or EXECUTE grants. When a paused monthly gift belongs to a quarantined cohort, automatic resume refusal, pause look checks, schedule facts and Mission Control resume-blocked tasks report `cohort_quarantined` and quarantined wording instead of claiming the Stripe account is disconnected.
