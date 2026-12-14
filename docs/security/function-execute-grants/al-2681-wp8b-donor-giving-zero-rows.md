## AL-2681 WP8b donor giving zero rows

| Function                                     | Security | EXECUTE grantees (exact) |
| -------------------------------------------- | -------- | ------------------------ |
| `private.donor_giving_after_donors()`        | DEFINER  | `postgres` (owner)       |
| `private.donor_giving_before_donor_delete()` | DEFINER  | `postgres` (owner)       |

Migration `20270197010000_al2681_donor_giving_zero_rows.sql` adds two trigger functions on `public.donors`. The `AFTER INSERT` statement trigger `donors_donor_giving` writes each new donor a ready row at zero in `private.donor_giving` for every currency of its organization's legal entities. The `BEFORE DELETE` row trigger `donors_donor_giving_delete` removes the deleted donor's rows at zero, so only a row with giving, or the posted ledger's own key, refuses the delete. Both run as their owner `postgres` for any caller, and both are revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`: no role calls them directly, and no request role gains a right on the table. Down drops both triggers and both functions and keeps every row.
