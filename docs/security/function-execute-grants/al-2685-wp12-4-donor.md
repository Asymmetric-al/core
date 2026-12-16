## AL-2685 WP12 donor monthly gifts

The signed-in donor calls these commands on their own token. They replace the six unused stubs with the same signatures. Only the command owner can invoke the private helpers.

| Function                                                                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.lock_recurring_cohort(uuid, uuid, uuid)`                                       | INVOKER  | `postgres` (owner)                  |
| `private.queue_recurring_change(uuid, uuid, uuid, integer, text, text, jsonb)`          | INVOKER  | `postgres` (owner)                  |
| `private.recurring_donor(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.recurring_next_date(uuid, uuid)`                                               | INVOKER  | `postgres` (owner)                  |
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

Migration `20270233010000_wp12_donor.sql` drops the raising stubs that `20270230010000_wp12_schema.sql` created in both schemas and recreates the six `public` signatures as `SECURITY DEFINER` commands. Each resolves the caller through `private.require_caller_donor_scope()`: the signed-in user, their one donor assignment and the donor linked to them through `account_links` in that organization. A tenant argument that differs from the request's organization is refused with 42501. A caller with no linked donor sees no gifts, and every control refuses with P0002. The commands then lock the gift by that donor, hide gifts that still need proof, and refuse a disconnected or live-mode account with 55000. No staff capability is read, so it is neither required nor sufficient.
