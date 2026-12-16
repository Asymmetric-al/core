## AL-2685 WP12 monthly giving for staff and missionaries

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.recurring_next_date(text, integer, date)`                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`     | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`  | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270234010000_wp12_staff_msn.sql` replaces the bodies of the three staff and missionary monthly giving commands and keeps their signatures, marks, owners and grants. The date helper runs with caller privileges. Its owner `postgres` and `tenant_guard` can execute it. The missionary read keeps its capability and also asks for a live missionary assignment and one worker record.
