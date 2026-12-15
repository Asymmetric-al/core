## AL-2685 WP12 donor monthly gifts

The portal supplies the verified login and expected organization. These service commands replace the six unused authenticated stubs. Only the command owner can invoke the private helpers.

| Function                                                                                      | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.lock_recurring_cohort(uuid, uuid, uuid)`                                             | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.queue_recurring_change(uuid, uuid, uuid, integer, text, text, jsonb)`                | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_donor(uuid, uuid)`                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_next_date(uuid, uuid)`                                                     | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `public.attach_recurring_setup(uuid, uuid, uuid, text)`                                       | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.cancel_recurring(uuid, uuid, uuid, integer, text)`                                    | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.change_recurring_amount(uuid, uuid, uuid, uuid, bigint, bigint, integer, text)`       | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.donor_recurring_commitments(uuid, uuid, integer)`                                     | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.prepare_recurring_pm_setup(uuid, uuid, uuid, integer)`                                | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.set_recurring_pm(uuid, uuid, uuid, uuid, text, jsonb, integer, text)`                 | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.attach_recurring_setup(uuid, uuid, uuid, text)`                                 | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.cancel_recurring(uuid, uuid, uuid, integer, text)`                              | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.change_recurring_amount(uuid, uuid, uuid, uuid, bigint, bigint, integer, text)` | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.donor_recurring_commitments(uuid, uuid, integer)`                               | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.prepare_recurring_pm_setup(uuid, uuid, uuid, integer)`                          | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.set_recurring_pm(uuid, uuid, uuid, uuid, text, jsonb, integer, text)`           | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270233010000_wp12_donor.sql` replaces only the unused donor signatures. Each public wrapper anchors the verified login in the expected organization through account_links. The command checks the active donor assignment and linked donor record before reading a gift or queuing a change. The browser cannot assert a login or attest a card.
