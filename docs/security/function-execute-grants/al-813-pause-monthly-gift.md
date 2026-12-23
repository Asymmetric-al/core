## AL-813 a donor pauses and resumes a monthly gift

| Function                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.follow_recurring_pause_op()`                                                | INVOKER  | `postgres` (owner)                      |
| `private.look_at_recurring_pause(uuid, uuid)`                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.queue_recurring_check(uuid, uuid, timestamptz)`                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.queue_recurring_system_op(uuid, uuid, text, jsonb, timestamptz)`            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.record_recurring_pause(uuid, uuid, uuid, uuid, integer, text, text, jsonb)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text)`               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_date_paused(uuid, uuid, date)`                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_gift_dates(uuid, uuid, date, date)`                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_group_task(uuid, uuid, text, text, text, text, boolean)`          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_held_pause(uuid, uuid)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_hold_changed(uuid, uuid)`                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_hold_expected(uuid, uuid, text, timestamptz)`                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_hold_payload(recurring_provider_ops, text)`                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_hold_reached(recurring_provider_ops, text, timestamptz)`          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_invoice_awaited(uuid, uuid, uuid, timestamptz, boolean)`          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_is_skip_hold(text, timestamptz, date, text)`                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_open_pause(uuid, uuid, date)`                                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_pause_busy(uuid, uuid)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_pause_plan(uuid, uuid, text, date)`                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_resume_task(uuid, uuid, uuid, text)`                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_schedule_facts(uuid, uuid, date)`                                 | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_skip_facts(uuid, uuid, date)`                                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_skip_in_force(uuid, uuid, date)`                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.see_recurring_hold(uuid, uuid, uuid, timestamptz, text, timestamptz)`       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.settle_recurring_hold(uuid, uuid, timestamptz, text, timestamptz)`          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.pause_recurring_gift(uuid, uuid, date, date, integer, text)`                 | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.preview_recurring_pause(uuid, uuid, text, date)`                             | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.recurring_due_work(integer)`                                                 | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.resume_recurring_gift(uuid, uuid, date, integer, text)`                      | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.apply_subscription_state(uuid, uuid, integer)`                         | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`                               | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.pause_recurring_gift(uuid, uuid, date, date, integer, text)`           | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.preview_recurring_pause(uuid, uuid, text, date)`                       | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)`                | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.resume_recurring_gift(uuid, uuid, date, integer, text)`                | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`                | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357010000_al813_pause_monthly_gift.sql` adds the pause, resume and preview commands with their `public` wrappers and the private functions named above that no earlier fragment lists, and replaces `private.queue_recurring_change`, `private.recurring_case`, `private.recurring_donor_page`, `private.recurring_skip_facts`, `private.refresh_recurring_request_task`, `public.recurring_due_work`, `public.staff_gift_commitment`, `tenant_guard.apply_invoice`, `tenant_guard.apply_subscription_state`, `tenant_guard.claim_recurring_op`, `tenant_guard.missionary_recurring_support`, `tenant_guard.record_recurring_op_result` and `tenant_guard.staff_recurring_commitments`. The replaced functions keep their signatures, marks, owners and grants. Only a signed-in donor linked to the gift can pause it, resume it or read the preview.
