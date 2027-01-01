## AL-2683 identity lifecycle

| Function                                                                    | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.lock_recurring_cohort(uuid, uuid, uuid, boolean)`                  | INVOKER  | `tenant_guard`, `postgres` (owner)  |
| `public.erase_person(uuid, uuid, uuid, text)`                               | INVOKER  | `postgres` (owner)                  |
| `tenant_guard.erase_person(uuid, uuid, uuid, text)`                         | DEFINER  | `tenant_guard` (owner)              |
| `private.erase_person(uuid, uuid, uuid, uuid, uuid, text)`                  | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.close_account(uuid, uuid)`                                          | DEFINER  | `postgres` (owner), `service_role`  |
| `public.lock_login(uuid, text)`                                             | INVOKER  | `postgres` (owner), `authenticated` |
| `platform.lock_login(uuid, text)`                                           | DEFINER  | `postgres` (owner), `authenticated` |
| `public.issue_closure_code(uuid, uuid, bytea)`                              | DEFINER  | `postgres` (owner), `service_role`  |
| `public.prove_closure_code(uuid, uuid, bytea)`                              | DEFINER  | `postgres` (owner), `service_role`  |
| `public.claim_identity_obligations(text[], integer, uuid)`                  | DEFINER  | `postgres` (owner), `service_role`  |
| `public.finish_identity_obligation(uuid, uuid, text)`                       | DEFINER  | `postgres` (owner), `service_role`  |
| `public.retry_identity_stops(integer)`                                      | DEFINER  | `postgres` (owner), `service_role`  |
| `public.identity_obligation_health()`                                       | DEFINER  | `postgres` (owner), `service_role`  |
| `public.identity_image_keys(uuid, uuid)`                                    | DEFINER  | `postgres` (owner), `service_role`  |
| `private.party_is_erased(uuid, uuid)`                                       | DEFINER  | `postgres` (owner)                  |
| `private.any_worker_is_erased(uuid, uuid[])`                                | DEFINER  | `postgres` (owner)                  |
| `private.refuse_erased_person()`                                            | DEFINER  | `postgres` (owner)                  |
| `private.keep_donor_erased()`                                               | DEFINER  | `postgres` (owner)                  |
| `private.keep_worker_erased()`                                              | DEFINER  | `postgres` (owner)                  |
| `private.refuse_closed_login()`                                             | DEFINER  | `postgres` (owner)                  |
| `private.keep_closed_profile()`                                             | INVOKER  | `postgres` (owner)                  |
| `private.owe_login(uuid, text, text, uuid)`                                 | INVOKER  | `postgres` (owner)                  |
| `private.owe_images(uuid, uuid, text, uuid)`                                | INVOKER  | `postgres` (owner)                  |
| `private.end_login_sessions(uuid)`                                          | INVOKER  | `postgres` (owner)                  |
| `private.stop_persons_gift(uuid, uuid, uuid, uuid)`                         | INVOKER  | `postgres` (owner)                  |
| `private.stop_persons_gifts(uuid, uuid[], uuid, uuid, text, uuid)`          | INVOKER  | `postgres` (owner)                  |
| `private.is_logins_gift(uuid, uuid, uuid, uuid)`                            | INVOKER  | `postgres` (owner)                  |
| `private.close_profile(uuid)`                                               | INVOKER  | `postgres` (owner)                  |
| `private.end_memberships(uuid, uuid[])`                                     | INVOKER  | `postgres` (owner)                  |
| `private.withdraw_erased_workers(uuid, uuid[], uuid[])`                     | INVOKER  | `postgres` (owner)                  |
| `private.retire_donor_photos(uuid, uuid[], uuid)`                           | INVOKER  | `postgres` (owner)                  |
| `private.empty_records_about(uuid, uuid[], uuid[], uuid[], uuid[], text[])` | INVOKER  | `postgres` (owner)                  |
| `private.login_session_is_live(uuid, uuid)`                                 | INVOKER  | `postgres` (owner)                  |
| `platform.require_operator()`                                               | INVOKER  | `postgres` (owner)                  |
| `private.lock_platform_operator_row(uuid)`                                  | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `authz.caller_is_verified_operator()`                                       | DEFINER  | `postgres` (owner), `authenticated` |
| `private.login_exists(uuid)`                                                | INVOKER  | `postgres` (owner)                  |

Migrations `20270357366870_al2683_identity_ledgers.sql` through `20270357366874_al2683_identity_image_keys.sql` add the erasure of a person by an organization, the closure of an account by its owner and the lock of a login by a platform operator (ADR-0239). No role holds a grant on their tables: `private.person_erasures`, `private.erased_parties`, `private.identity_obligations`, `private.account_closures`, `private.closure_codes` and `private.login_locks`.

Migration `20270357366873` preserves the owner and grants of `platform.require_operator()`. Each operator command still requires a listed caller and a second factor. The caller must also have a live Auth session and no recorded login lock. A replacement session cannot restore operator access while the Auth ban is pending.

The same migration replaces the body of `private.lock_platform_operator_row(uuid)` and keeps its owner, grants, `VOLATILE` marking and five-second lock limit. After it holds the caller's row on the operator list, it refuses (42501) a login with a row in `private.login_locks`. `tenant_guard.begin_eve_operator_command` already calls it, so a locked operator can open no Eve command or read. The opening does not change, and the guard gains no privilege on `private.login_locks`. The rollback restores the body from `20270147010000`.

It also replaces the body of `authz.caller_is_verified_operator()`, the row predicate of the 29 `eve_admin_select` policies, and keeps its owner, marks and grants. The predicate is now false for a login with a row in `private.login_locks`, so a locked operator's direct `SELECT` on an Eve table returns no row. `authenticated` gains no privilege on `private.login_locks`. The rollback restores the body from `20270145010000`.

A command changes the database alone. What the auth server, the file store or the payment provider must still do is a row in `private.identity_obligations`, which the server leases with `claim_identity_obligations` and closes with `finish_identity_obligation`. A login counts as deleted or banned, and a folder as empty, only when the database can see it.

The cleanup worker reads up to 100 image keys for an unexpired lease. The database chooses keys in the recorded folder created by the cutoff time. The worker removes them through Storage. It cannot mark a folder complete while any of those objects remain.
