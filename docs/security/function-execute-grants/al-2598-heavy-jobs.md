## AL-2598 one queue for the heavy jobs of an organization

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_first_importer_start()`                                                          | INVOKER  | `postgres` (owner)                      |
| `public.list_given_up_import_starts(integer)`                                                   | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean)`  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.first_waiting_job(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.give_up_reversal(uuid, uuid, bigint)`                                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.heavy_blocker(uuid, text, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_heavy_queue(uuid)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_waits_for(public.imports_migration_imports)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.open_job_turn(public.imports_migration_import_reversals)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_job_turn(public.imports_migration_job_turns, text)`                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_next_import(uuid)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_waiting_import(uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.running_heavy_job(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.start_job_turn(public.imports_migration_job_turns)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.start_waiting_import(uuid, uuid)`                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.waiting_jobs(uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357470400_al2598_heavy_jobs.sql` adds `first_waiting_job`, `heavy_blocker`, `hold_heavy_queue`, `import_waits_for`, `open_job_turn`, `release_job_turn`, `start_job_turn` and `waiting_jobs`. It replaces the other twelve, with their signatures, owners and grants unchanged.

An organization runs one heavy job at a time: an import, an Import reversal, the review of a held row or the first importer. Imports and reversals that wait stand in one order, that of their Confirms. `heavy_blocker` says what keeps a job from starting, and every start asks it under the same lock of the organization. The commands and the worker entries of an Import reversal (AL-2598, `20270357470600`) open, start and release its turns. `release_job_turn` returns the request that it stored for the next import, or null.

`read_data_import` and `read_data_imports` also say what an import waits for. Of a reversal that runs, they give the start and the name of the person who confirmed it, and no name when that person's Party is above `sensitive`. They give no ID, no title and no place in the queue.
