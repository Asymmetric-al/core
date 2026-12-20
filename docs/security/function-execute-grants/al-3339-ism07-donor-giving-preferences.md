## Function replaced by AL-3339 ism07 (ISM-07, donor giving preferences)

| Function                                                 | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------- | -------- | ----------------------------------- |
| `public.update_donor_portal_profile(uuid, jsonb, jsonb)` | DEFINER  | `postgres` (owner), `authenticated` |

`20270251010000_ism07_donor_giving_preferences_merge.sql` replaces
`public.update_donor_portal_profile` in place, keeping its signature, owner,
security, empty search path and grants. It revokes `PUBLIC`, `anon` and
`authenticated` and then grants `authenticated` again, as
`20270141010000_audit_c1_portal_correctness.sql` did. The donor patch's
`giving_preferences` is now merged key by key into the stored object, and only
the two visibility booleans the portal reads back
(`defaultAnonymousToRecipient`, `defaultAnonymousToPublic`) are accepted.
Anything else is refused with `22023` / `invalid_giving_preferences`. No
standing function's EXECUTE grants changed.
