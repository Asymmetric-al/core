## AL-2685 WP12 donor monthly gifts

The signed-in donor calls these commands on their own token. Only the owner has direct EXECUTE on the private helpers.

| Function                                                                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.expire_recurring_setups()`                                                     | INVOKER  | `postgres` (owner)                  |
| `private.lock_recurring_cohort(uuid, uuid, uuid)`                                       | INVOKER  | `postgres` (owner)                  |
| `private.queue_recurring_change(uuid, uuid, uuid, integer, text, text, jsonb)`          | INVOKER  | `postgres` (owner)                  |
| `private.recurring_donor(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.recurring_next_date(uuid, uuid)`                                               | INVOKER  | `postgres` (owner)                  |
| `private.require_recurring_edit(uuid, uuid)`                                            | INVOKER  | `postgres` (owner)                  |
| `public.attach_recurring_setup(uuid, uuid, text)`                                       | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.cancel_recurring(uuid, uuid, integer, text)`                                    | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)`       | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.donor_recurring_commitments(uuid, integer)`                                     | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.prepare_recurring_pm_setup(uuid, uuid, integer)`                                | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`                 | DEFINER  | `authenticated`, `postgres` (owner) |
| `tenant_guard.attach_recurring_setup(uuid, uuid, text)`                                 | DEFINER  | dropped; no grantees                |
| `tenant_guard.cancel_recurring(uuid, uuid, integer, text)`                              | DEFINER  | dropped; no grantees                |
| `tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)` | DEFINER  | dropped; no grantees                |
| `tenant_guard.donor_recurring_commitments(uuid, integer)`                               | DEFINER  | dropped; no grantees                |
| `tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer)`                          | DEFINER  | dropped; no grantees                |
| `tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`           | DEFINER  | dropped; no grantees                |

Migration `20270233010000_wp12_donor.sql` replaces the stubs from `20270230010000_wp12_schema.sql` with six `public` commands of the same signatures. Each resolves the signed-in user, donor assignment and organization through `private.require_caller_donor_scope()`. A mismatched tenant returns 42501. The read shows only gifts linked through that donor’s `account_links` record and hides gifts awaiting proof. A caller without a linked donor sees an empty list and receives P0002 on writes. Staff capabilities confer no access.

The donor can still read a gift when its account cannot accept changes. Writes lock the binding, group and cohort. Active and past-due gifts in managed test mode permit edits and stops on active bindings. Restricted bindings still permit stops and stop retries. A pending or disconnected binding, live mode or lost control prevents changes with 55000. The revision trigger expires unused card setups in the writer’s transaction and leaves applied setups available for exact retries. Disable checkout and restore both intake stubs before rolling back these commands.
