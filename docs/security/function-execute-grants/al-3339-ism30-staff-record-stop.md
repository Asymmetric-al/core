## AL-3339 ISM30 staff stop records for monthly gifts on disconnected accounts

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270256010000_al3339_ism30_staff_record_stop.sql` replaces the body of the staff cancellation command. Its signature, marks, owner and grants stay the same. On a cohort whose payment account is disconnected, the command now records the stop instead of refusing it. The cancel request is written parked, so nothing is sent to the lost account. Its rollback restores the body of `20270234010000` with the same grants.
