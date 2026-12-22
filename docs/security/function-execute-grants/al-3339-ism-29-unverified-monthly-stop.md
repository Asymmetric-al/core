## AL-3339 ISM-29 unverified monthly gift stop

| Function                                                           | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.lock_recurring_cohort(uuid, uuid, uuid, boolean)`         | INVOKER  | `tenant_guard`, `postgres` (owner) |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner) |

Migration `20270255020000_al3339_unverified_monthly_stop.sql` replaces both bodies and keeps their signatures, owner, attributes and grants. A gift attributed by an email match (`needs_proof`) now reaches its linked donor as an unverified gift: the donor list answers only its id, status, revision, control state, whether a stop can be requested and whether a stop failed. No amount, line, date, invoice or card detail appears. The lock admits such a gift only for a stop, so every other donor command still answers P0002, and a stop on a disconnected account is still recorded and parked. The stop does not clear `needs_proof`; the one-time mailbox code that clears it is not built yet.

`rollback_20270255020000_al3339_unverified_monthly_stop.sql` restores both earlier bodies, which hide the gift again. A stop recorded meanwhile stays recorded.
