## Functions added by AL-2681 (WP8b annual giving activity)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270119010000_wp8b_3_p7_annual_export.sql` adds this reader. The year is the only input. The reader resolves the caller's active donor assignment, profile and unique donor through the organization's account link and Party. It returns one donor's gift pages in a single PostgreSQL snapshot. Each page carries the year's count. No table or role gains write access.
