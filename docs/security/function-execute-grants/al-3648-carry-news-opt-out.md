## AL-3648 carry a donor's news opt-out to a new sign-in e-mail

| Function                                                                        | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)` | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.carry_news_opt_outs(uuid, text, text)`                                 | INVOKER  | `postgres` (owner)                 |

Migration `20270321510000_al3648_carry_news_opt_out.sql` patches the first function in place. Its signature, marks and grants do not change.

- `finish_address_change_request` calls the second function when the request ends `applied`, in the same transaction. A declined, refused or repeated finish does not.
- `carry_news_opt_outs` is new. For each organization where the login is the only one linked to a donor who is mailed at the new sign-in address, because the record has no address of its own that can be mailed, it copies the `unsubscribe` rows from the old address to the new one. It revokes `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`, then grants its owner, `postgres`, by name.

No role gains a right on `public.email_suppressions`, and the guard gains no function. The rollback file restores the earlier body with the same grants and drops the copy.
