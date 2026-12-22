## AL-3632 A worker field leaves the donor gift list and the missionary's own profile save

| Function                                        | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------- | -------- | ----------------------------------- |
| `public.donor_own_donations(integer, integer)`  | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_own_profile(uuid, jsonb, jsonb)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270268170000_al3632_gift_list_unused_field.sql` replaces both bodies and keeps their signatures, marks, owner and grants. The gift list no longer returns the worker's `mission_field`. The missionary's own profile save refuses that field with 42501, as the field policy says, and still saves phone, location and social links. `rollback_20270268170000_al3632_gift_list_unused_field.sql` restores both earlier definitions.
