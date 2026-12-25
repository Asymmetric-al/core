## AL-813 restart: a donor starts a stopped monthly gift again

| Function                                                                                                                  | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.lock_restarted_gift(uuid, uuid, jsonb, jsonb)`                                                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_begun_gifts(uuid, uuid[])`                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`                                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_gift_is_own(uuid, uuid, uuid)`                                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_gift_restart_state(uuid, uuid)`                                                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_family(uuid, uuid)`                                                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_history(uuid, uuid, uuid, boolean)`                                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_lines(uuid, uuid)`                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_root(uuid, uuid)`                                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_restart_state(uuid, uuid)`                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_schedule_facts(uuid, uuid, date)`                                                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_stopped_on(uuid, uuid)`                                                                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.recurring_restart_terms(uuid, jsonb)`                                                                             | INVOKER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.recurring_restart_terms(uuid, uuid, jsonb)`                                                                 | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`                                                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357364300_al813_restart_monthly_gift.sql` adds `private.lock_restarted_gift`, `private.recurring_begun_gifts`, `private.recurring_gift_is_own`, `private.recurring_gift_restart_state`, `private.recurring_restart_family`, `private.recurring_restart_history`, `private.recurring_restart_lines`, `private.recurring_restart_root`, `private.recurring_restart_state`, `private.recurring_stopped_on`, `tenant_guard.recurring_restart_terms` and its `public` wrapper, and replaces `private.recurring_donor_page`, `private.recurring_schedule_facts`, `tenant_guard.begin_recurring_gift` and `tenant_guard.staff_recurring_commitments`. The replaced functions keep their signatures, marks, owners and grants. Only the server's checkout can run `recurring_restart_terms`, for the login it verified. It answers a gift that is not that login's own as one that does not exist.
