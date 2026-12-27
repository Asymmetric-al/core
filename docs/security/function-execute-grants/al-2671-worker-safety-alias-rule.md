## AL-2671 worker alias rule

| Function                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.alias_repeats_name(text,text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.alias_is_confirmable(text,text)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.worker_known_names(uuid,uuid[])`                                            | DEFINER  | `postgres` (owner)                      |
| `private.worker_alias_conflicts(uuid,uuid[])`                                        | DEFINER  | `postgres` (owner)                      |
| `private.require_distinct_worker_alias(uuid,uuid)`                                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.require_confirmable_pseudonym(text,text)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.withheld_folded_names_for_parties(uuid,uuid[])`                             | DEFINER  | `postgres` (owner)                      |
| `private.parties_alias_check()`                                                      | DEFINER  | `postgres` (owner)                      |
| `private.party_restricted_alias_check()`                                             | DEFINER  | `postgres` (owner)                      |
| `private.import_create_person_or_fund(uuid,uuid,bigint)`                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)`         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.worker_alias_warnings()`                                                     | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270326010000_al2671_worker_safety_alias_rule.sql` replaces the publish check's name reader, the two alias triggers, the import's row validation and person writer and the earlier signatures of the two worker commands in place, keeping their owners and grants. It adds one reader of a worker's known names, which only its owner may execute, the comparison, and the refusals the guard commands call: the definer refusal answers by raising or returning nothing, so `tenant_guard` never reads the names. The new signatures of `restrict_worker_publication` and `create_worker` take `p_alias_is_pseudonym` with no default and hold the grants of the earlier ones, which stay for the running release. `worker_alias_warnings()` takes no argument: it reads the caller's selected organization, refuses a caller without `safety.restrict_publication` (`42501`) and returns assignment IDs and kinds of source, never a name.
