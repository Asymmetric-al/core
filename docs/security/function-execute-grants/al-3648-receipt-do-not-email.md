## AL-3648 a receipt respects do-not-email

| Function                                                | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_receipt_delivery_states(uuid[], boolean)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270276170000_al3648_receipt_do_not_email.sql` replaces the function in place, from its definition in the database. Its signature, marks and grants do not change, and the migration issues no function grant or revoke. The function now says that a stopped receipt can be sent again only when the donor is not marked do-not-email either, as the email consent gate decides. The rollback file restores the earlier body with the same grants.
