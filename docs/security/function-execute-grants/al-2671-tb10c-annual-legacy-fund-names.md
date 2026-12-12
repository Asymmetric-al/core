## Functions changed by AL-2671 (TB10c annual legacy fund names)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270171010000_al2671_annual_legacy_fund_names.sql` skips the legacy gift's worker lookup when the gift has a fund. The fund's own worker and posted lines still supply names under the existing visibility rules. The signature, owner, grants, `STABLE`, `PARALLEL UNSAFE`, `SECURITY DEFINER` and empty search path are unchanged.
