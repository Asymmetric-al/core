## Functions changed by AL-2671 FR-139 (each purpose of a split gift)

| Function                                                         | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)`                          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_portal_gift_page(uuid, uuid, uuid, text, integer)` | DEFINER  | `postgres` (owner), `service_role`  |

Migration `20270357285000_al2671_split_gift_purposes.sql` replaces both bodies in place so the donor portal can show each purpose of a split gift with its own amount. `donor_portal_gift_page` adds `given_amount_cents` and `fee_cover_given_cents` to each posted line. `donor_annual_activity` adds `purposes` and `fee_cover` to a gift that has money for more than one purpose. The names follow the same rules as before, and each donor still reads only their own gifts. The signatures, result columns, owner, grants, `STABLE`, `SECURITY DEFINER` and empty search path are unchanged.
