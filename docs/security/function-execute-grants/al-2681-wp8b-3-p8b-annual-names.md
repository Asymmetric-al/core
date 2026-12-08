## Functions changed by AL-2681 (WP8b-3 P8b annual names)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270131010000_wp8b_3_p8b_annual_names.sql` replaces `public.donor_annual_activity(integer)` to trim whitespace on `donors.name` and fall through on blank `profiles.email` while preserving its exact `SECURITY DEFINER`, `search_path = ''`, `postgres` owner, and `authenticated` execute grant.
