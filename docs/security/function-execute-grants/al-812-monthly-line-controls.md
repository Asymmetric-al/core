## AL-812 and AL-813 a donor changes one line, or the next date, of a monthly gift

| Function                                                                                                       | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.add_recurring_epoch(uuid, uuid, date, date, integer, date)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.add_recurring_terms(uuid, uuid, uuid, date, uuid, date, bigint, text, text, timestamptz)`             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.change_recurring_schedule(uuid, uuid, uuid, uuid, text, uuid, uuid, uuid, date, date, integer, text)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.confirm_recurring_next_date(uuid, uuid)`                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.postpone_recurring_line_end(uuid, uuid, text, boolean)`                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb)`                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_change_plan(uuid, uuid, uuid, text, uuid, uuid, uuid, date)`                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_date_change(uuid, uuid)`                                                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_fee_for(uuid, uuid, bigint)`                                                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_gift_dates(uuid, uuid, date, date)`                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_line_label(uuid, uuid, uuid)`                                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_line_task_changed()`                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.recurring_lines_at(uuid, uuid, integer)`                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_next_date(uuid, uuid)`                                                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_lines(uuid, uuid)`                                                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_running_lines(uuid, uuid)`                                                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_skip_facts(uuid, uuid, date)`                                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_terms_due(uuid, uuid, integer, date)`                                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_terms_on(uuid, uuid, uuid, date, timestamptz)`                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.refresh_recurring_request_task(uuid, uuid, boolean)`                                                  | INVOKER  | `postgres` (owner)                      |
| `private.refresh_task_attention(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner)                      |
| `private.require_settled_fund_commitments()`                                                                   | INVOKER  | `postgres` (owner)                      |
| `private.schedule_recurring_line_end(uuid, uuid)`                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text)`                       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.change_recurring_next_date(uuid, uuid, date, date, integer, text)`                                     | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.end_recurring_line(uuid, uuid, uuid, date, integer, text)`                                             | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.list_recurring_destinations(uuid, uuid, text)`                                                         | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date)`                                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text)`                                  | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.staff_gift_commitment(uuid)`                                                                           | DEFINER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)`                                           | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                                                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text)`                 | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.change_recurring_next_date(uuid, uuid, date, date, integer, text)`                               | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`                                                         | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)`                                    | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.crm_task_assignments(uuid)`                                                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.end_recurring_line(uuid, uuid, uuid, date, integer, text)`                                       | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.list_recurring_destinations(uuid, uuid, text)`                                                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`                                             | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer)`                                           | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date)`                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)`                                          | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text)`                            | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`                                          | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357366961_al812_monthly_line_controls.sql` adds the destination, last date, end, next date, preview and destination list commands with their `public` wrappers, the trigger function `private.recurring_line_task_changed` and the thirteen other private functions named above that no earlier fragment lists, and replaces `private.queue_recurring_change`, `private.recurring_donor_page`, `private.recurring_gift_dates`, `private.recurring_next_date`, `private.recurring_restart_lines`, `private.recurring_skip_facts`, `private.recurring_terms_on`, `private.refresh_recurring_request_task`, `private.refresh_task_attention`, `private.require_settled_fund_commitments`, `public.staff_gift_commitment`, `tenant_guard.adopt_recurring_invoice_case`, `tenant_guard.apply_invoice`, `tenant_guard.claim_recurring_op`, `tenant_guard.close_monthly_follow_up`, `tenant_guard.crm_task_assignments`, `tenant_guard.missionary_recurring_support`, `tenant_guard.missionary_supporter_recurring`, `tenant_guard.record_recurring_op_result` and `tenant_guard.staff_recurring_commitments`. The replaced functions keep their signatures, marks, owners and grants. Only a signed-in donor linked to the gift can change it or read its preview and destinations. The follow-up about a line that could not be ended (`recurring_line_not_ended`) is shown only to staff who hold `contributions.apply_corrections`, as the other monthly gift follow-ups are.
