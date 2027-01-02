## AL-2687 worker country risk and lowering consent

| Function                                                                                                     | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.current_country_risk(uuid)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.end_worker_country_hold()`                                                                          | DEFINER  | `postgres` (owner)                      |
| `private.erase_worker_country_risk()`                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.guard_erased_worker_country_risk()`                                                                 | DEFINER  | `postgres` (owner)                      |
| `private.security_level_rank(text)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settle_country_risk_reviews()`                                                                      | DEFINER  | `postgres` (owner)                      |
| `public.adopt_country_risk_seed(text, integer, uuid, text)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.create_worker_in_country(text, text, text, text, text, text, text, uuid, text, boolean)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.keep_country_risk_review(uuid, text)`                                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.lower_worker_protection(uuid, text, text, boolean, date, text, text)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_country_risk()`                                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_worker_country(uuid, text)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_country_risk(jsonb, text, integer, uuid, text)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_worker_country(uuid, text, text)`                                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.worker_has_country_hold(uuid)`                                                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.adopt_country_risk(tenant_guard.command_context, jsonb, text, integer, uuid, text)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.adopt_country_risk_seed(uuid, text, integer, uuid, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_country_risk(uuid, uuid[], text)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_worker_in_country(uuid, text, text, text, text, text, text, text, uuid, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.keep_country_risk_review(uuid, uuid, text)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lift_worker_restriction(uuid, uuid, text, boolean, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lock_country_risk(tenant_guard.command_context)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.lock_country_risk_workers(uuid, uuid[])`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.lower_worker_protection(uuid, uuid, text, text, boolean, date, text, text)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_country_risk(uuid)`                                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_worker_country(uuid, uuid, text)`                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_country_risk(uuid, jsonb, text, integer, uuid, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_worker_country(uuid, uuid, text, text)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.worker_has_country_hold(uuid, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366946_al2687_country_risk.sql` adds every function above except `tenant_guard.lift_worker_restriction`. The signed-in caller uses the `public` wrappers, which run as the caller. Each `tenant_guard` command checks the current staff assignment. A policy change, a lowering and every read also need Security Clearance held through a role, except `worker_has_country_hold`. That one needs `safety.restrict_publication` and answers only whether clearing a worker's do-not-publish needs their agreement. The functions that only `tenant_guard` can run are steps of those commands. The four functions that only `postgres` can run are triggers: they close answered reviews, end a country hold, erase a worker's country risk, and refuse new records for an erased worker.

The guard can read and insert the five tenant-scoped tables. It can update the effect counts of a policy version, a worker's country and hold, the level and closure of a review, and the time an agreement was used. It can only read the lists Core offers, and it can delete nothing.

Migration `20270357366947_al2687_country_risk_lowering.sql` replaces `tenant_guard.lift_worker_restriction` with the same signature, owner and grantees. It refuses to lower a level, or to end a country hold, without the agreement that `tenant_guard.lower_worker_protection` records in the same transaction.
