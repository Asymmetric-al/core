## Functions changed by AL-2671 (TB10 annual activity names)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270150010000_al2671_annual_activity_names.sql` replaces the body of `public.donor_annual_activity(integer)` so that a donor's annual statement builds fund and worker names once each, only for the funds and workers the donor's gifts name. It preserves the function's signature, result columns, `SECURITY DEFINER`, `STABLE`, `search_path = ''`, `postgres` owner and `authenticated` execute grant.
