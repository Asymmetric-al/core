## AL-3339 ISM-12e missionary posted gift history

| Function                                      | Security | EXECUTE grantees (exact)            |
| --------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_posted_gift_history(date)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270311180000_al3339_missionary_posted_gift_history.sql` adds a read for Home and Analytics. It takes the caller's effective lines and redacted donor IDs from `public.missionary_posted_effective_lines(date)`, checks the current tenant and reads only the recurring flag from the matching intake. A left join keeps imported gifts without an intake. The function returns no intake, commitment or provider identifiers. All existing grants stay unchanged.
