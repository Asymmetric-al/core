## AL-2685 WP12 donor monthly gifts

The six public functions keep the invoker wrappers from `20270230010000`. Migration `20270233010000` replaces the guarded command bodies. Only a signed-in donor can use these commands for their own linked record.

| Function                                                                                | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.expire_recurring_setups()`                                                     | INVOKER  | `postgres` (owner)                      |
| `private.lock_recurring_cohort(uuid, uuid, uuid, boolean)`                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb)`    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor(uuid, uuid, uuid)`                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_next_date(uuid, uuid)`                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_require_sendable(uuid, uuid, uuid)`                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.require_recurring_edit(uuid, uuid)`                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.attach_recurring_setup(uuid, uuid, text)`                                       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.cancel_recurring(uuid, uuid, integer, text)`                                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)`       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.donor_recurring_commitments(uuid, integer)`                                     | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.prepare_recurring_pm_setup(uuid, uuid, integer)`                                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`                 | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.attach_recurring_setup(uuid, uuid, text)`                                 | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.cancel_recurring(uuid, uuid, integer, text)`                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.donor_recurring_commitments(uuid, integer)`                               | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer)`                          | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)`           | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Each command enters the organization on the caller’s token. The command requires a donor assignment and checks that exact assignment under lock. The donor ID comes from the account link. A mismatched organization or role returns 42501. A missing link gives an empty list or P0002 on writes. Gifts awaiting proof stay hidden.

The donor can change amounts and cards for managed test-mode gifts on active bindings. Restricted bindings still permit stops. A verified donor can record a stop after disconnection. The request stays parked and the gift stays pending, since the provider may still charge the donor. Pending bindings, live mode and quarantined cohorts refuse new requests. The revision trigger expires unused card setups and preserves applied setups for exact retries.

Disable checkout and restore the intake stubs before rolling back donor controls. The rollback restores the six refusing guard bodies and removes the donor helpers and their additional grants.
