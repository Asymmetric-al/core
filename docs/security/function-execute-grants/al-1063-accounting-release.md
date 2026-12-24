## AL-1063 the accounting release of gifts to Native books, and AL-1062 its review

| Function                                                                                       | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_gift_admission(uuid, uuid, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_limit()`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_candidate(uuid, uuid, tenant_guard.command_context, date, uuid[])` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_evidence(uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_lines(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_closed()`                                                          | DEFINER  | `postgres` (owner)                      |
| `private.accounting_release_complete()`                                                        | DEFINER  | `postgres` (owner)                      |
| `private.accounting_intent_released()`                                                         | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.read_accounting_release_review(uuid, uuid, date, uuid)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_releases(uuid, uuid, bigint)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_release(uuid, uuid, uuid)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_release_review(uuid, uuid, date, uuid)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_releases(uuid, uuid, bigint)`                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_release(uuid, uuid, uuid)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357351000_al1063_accounting_release.sql` adds four guarded human commands with their `public` wrappers. The three reads need `accounting.view` and write nothing. `create_accounting_release` needs `accounting.release`. It writes one release with its gifts, their posting intents and one evidence record, and one audit row, or nothing. It posts no journal entry and calls nothing outside the database.

No request role reads the three new tables, the service role included. The trigger functions are definers and nobody may call them. They refuse, for every role that writes, a release that is not whole, a row added to a release that was made before, and a posting intent without a release.

The migration replaces seven standing functions with the same owner, mode and grantees: `private.accounting_books_position`, `private.accounting_gift_kind`, `private.accounting_gift_content`, `private.accounting_posting_intent_complete`, `private.accounting_earlier_activity`, `tenant_guard.admit_posted_gift_to_accounting` and `authz.assignment_capabilities(uuid)`. The list of the last one grows by `accounting.release`.

It drops and creates `private.accounting_gift_line_terms(uuid, uuid)` again, because the function now also returns the key of the donor terms and the version of the decision on them. Its owner, mode and grantees stay: a definer that only `postgres` may call. `private.accounting_release_complete` calls it at commit.
