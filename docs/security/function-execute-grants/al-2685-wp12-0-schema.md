## AL-2685 WP12 monthly giving contract

| Function                                                                                                                  | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.donor_pledges_stop_new_rows()`                                                                                   | INVOKER  | `postgres` (owner)                      |
| `private.require_settled_recurring_gifts()`                                                                               | INVOKER  | `postgres` (owner)                      |
| `public.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)`                                                            | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.apply_invoice(uuid, integer, jsonb)`                                                                              | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.apply_subscription_state(uuid, integer)`                                                                          | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.attach_recurring_setup(uuid, uuid, text)`                                                                         | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.begin_recurring_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)`             | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.cancel_recurring(uuid, uuid, integer, text)`                                                                      | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.cancel_recurring_staff(uuid, uuid, text, integer, text)`                                                          | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)`                                         | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.claim_recurring_op(uuid, integer)`                                                                                | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.donor_recurring_commitments(uuid, integer)`                                                                       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.missionary_recurring_support(uuid, uuid[], integer)`                                                              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.prepare_recurring_pm_setup(uuid, uuid, integer)`                                                                  | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.record_recurring_op_result(uuid, integer, jsonb)`                                                                 | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.recurring_due_work(integer)`                                                                                      | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`                                                   | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.signed_in_recurring_gift_for_fund(uuid, jsonb)`                                                                   | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.signed_in_recurring_gift_for_worker(uuid, jsonb)`                                                                 | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.staff_recurring_commitments(uuid, uuid, text, integer)`                                                           | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)`                                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                                                                  | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.apply_subscription_state(uuid, uuid, integer)`                                                              | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.attach_recurring_setup(uuid, uuid, text)`                                                                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.cancel_recurring(uuid, uuid, integer, text)`                                                                | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text)`                                                    | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)`                                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`                                                                    | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.donor_recurring_commitments(uuid, integer)`                                                                 | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`                                                        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer)`                                                            | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)`                                                     | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`                                             | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb)`                                                               | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`                                                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270230010000_wp12_schema.sql` adds the monthly giving tables and their command signatures. Public wrappers route workers by stored organization and human calls by request context. The command bodies refuse work until their implementations ship. Only postgres can insert legacy pledges. An organization cannot close while monthly gifts are live, provider work is unsettled, an invoice case is open or an invoice needs reconciliation. On invoice cases, `service_role` can read only `tenant_id` and `resolved_at`.
