## Functions added or changed by AL-2681 (WP8b pull request 2a, the posting worker)

| Function                                         | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------ | -------- | -------------------------------------- |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.auto_post_staged_gift(uuid)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.money_due_work(integer)`                 | INVOKER  | `postgres` (owner), `service_role`     |

`20261206010000_wp8b_2a_auto_posting_worker.sql` adds the posting worker. The
guard function enters the gift's organization as a worker, requires
`READ COMMITTED`, and posts one clean, paid, line-based gift in approval's own
transaction while the organization's automatic-posting setting is on: the same
locks in the same order, the same refusals, and `posted_by_mode` `auto` with no
user, no assignment and the setting's version. It writes no command log. A gift
that has ever had a hold is left to a person; one that only waits gets no hold.
The wrapper reads the gift's organization from the gift alone and answers
`unknown_anchor` when there is none. `public.money_due_work` gains its fifth
list, `auto_post`, with its security and grantees unchanged. The migration
revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before
granting. No grant on any table changes.
