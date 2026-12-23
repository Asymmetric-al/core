## AL-3648 a receipt respects do-not-email, and a donor's news choice

| Function                                                 | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_receipt_delivery_states(uuid[], boolean)`  | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_donor_portal_profile(uuid, jsonb, jsonb)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_own_news_opt_out()`                        | DEFINER  | `postgres` (owner), `authenticated` |
| `private.donor_mail_key(uuid, uuid)`                     | INVOKER  | `postgres` (owner)                  |

Migration `20270319020000_al3648_receipt_do_not_email.sql` replaces the first two functions in place. Their signatures, marks and grants do not change.

- `staff_receipt_delivery_states` now says that a stopped receipt can be sent again only when the donor is not marked do-not-email either, as the email consent gate decides.
- `update_donor_portal_profile` takes the donor's news choice as `news_opt_out`. It writes or removes one `unsubscribe` row with no list, for the address the caller is mailed at. Turning news on also sets `do_not_email` to false. The donor can no longer set that flag to true.
- `donor_own_news_opt_out` is new. It tells the signed-in donor whether that row exists, as yes or no. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role`, then grants `authenticated`.
- `donor_mail_key` is new. It gives the two functions above, and the one-time conversion in the same migration, the suppression key of a donor's address: their own, else the sign-in address of the one linked login. It revokes `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`.

No role gains a right on `public.email_suppressions`. The rollback file restores the earlier bodies with the same grants and drops the reader and the helper.
