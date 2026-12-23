## AL-3338 quarantined recurring gift cohorts

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.park_disconnected_recurring_ops()`                           | INVOKER  | `postgres` (owner)                      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)`  | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270268160800_al3338_quarantined_recurring_cohorts.sql` replaces the four function bodies in place without changing their signatures, marks, owners or EXECUTE grants. Disconnecting a payment binding keeps quarantined cohorts quarantined while still parking pending provider operations; staff and donor commitment reads give `quarantined` precedence over disconnected, pending or live-mode masking; and staff invoice-case adoption locks the invoice's cohort and refuses open cases on quarantined cohorts while preserving `control_lost` adoption and idempotent replays of already-adopted cases.
