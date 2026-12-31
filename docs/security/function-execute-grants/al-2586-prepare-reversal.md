## AL-2586 prepare an Import reversal

| Function                                                                                                                              | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.analyze_import_effects_once()`                                                                                               | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.guard_import_reversal()`                                                                                                     | INVOKER  | `postgres` (owner)                     |
| `private.guard_job_turn()`                                                                                                            | INVOKER  | `postgres` (owner)                     |
| `private.guard_reversal_outcome()`                                                                                                    | INVOKER  | `postgres` (owner)                     |
| `public.give_up_reversal(uuid, uuid, bigint)`                                                                                         | INVOKER  | `postgres` (owner), `service_role`     |
| `public.interrupt_reversal(uuid, uuid, bigint, text)`                                                                                 | INVOKER  | `postgres` (owner), `service_role`     |
| `public.prepare_import_reversal(uuid, uuid, uuid, uuid, integer)`                                                                     | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_import_reversals(uuid, uuid, uuid[])`                                                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_reversal_items(uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)`                                         | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_reversal_job(uuid, uuid)`                                                                                                | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_reversal_page(uuid, uuid, bigint)`                                                                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.record_reversal_page(uuid, uuid, bigint, jsonb)`                                                                              | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.end_reversal_chunk(public.imports_migration_import_reversals, uuid, bigint, text)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.give_up_reversal(uuid, uuid, bigint)`                                                                                   | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.hold_reversal(uuid, uuid, bigint, boolean, boolean)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.hold_reversal_switches(uuid)`                                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_still_writes(public.imports_migration_imports)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.interrupt_reversal(uuid, uuid, bigint, text)`                                                                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.prepare_import_reversal(uuid, uuid, uuid, uuid, uuid, integer)`                                                         | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_reversals(uuid, uuid, uuid, uuid[])`                                                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_reversal_items(uuid, uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)`                             | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_reversal_job(uuid, uuid)`                                                                                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_reversal_page(uuid, uuid, bigint)`                                                                                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_reversal_page(uuid, uuid, bigint, jsonb)`                                                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reversal_closed(public.imports_migration_import_reversals, public.imports_migration_imports, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_decision(text, text)`                                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_evidence_fits(public.imports_migration_imports)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_is_on(uuid)`                                                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_job(public.imports_migration_import_reversals, public.imports_migration_imports, integer, text)`               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_keys(public.imports_migration_import_reversals, integer)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_page(public.imports_migration_import_reversals, integer)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_reader(uuid, uuid, uuid, text[])`                                                                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_target(text, text, uuid, uuid)`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_time(timestamp with time zone)`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reversal_units(public.imports_migration_import_reversals, uuid[], text[])`                                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.seal_reversal(public.imports_migration_import_reversals, text)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.store_reversal_step(public.imports_migration_import_reversals, text, text, uuid, text, uuid, integer)`                  | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270357366759_al2586_prepare_reversal.sql` adds all of these functions and replaces none.

Only the server can call the eight wrappers, because they name people and records. A signed-in person cannot call any of them. `prepare_import_reversal`, `read_import_reversals` and `read_reversal_items` take the organization from the assignment. They check the live assignment and its rights: Prepare needs `imports.reverse`, the list needs `imports.prepare` or `imports.reverse`, and the summary also accepts `imports.view`. The five functions of the job take the organization from the dispatch request and compare it with the expected one.

`read_reversal_page`, `record_reversal_page` and `interrupt_reversal` need the current lease of the page. `read_reversal_job` changes nothing and needs no lease. `give_up_reversal` ends an attempt only when its request is a dead letter, was never taken, or is still held by the caller.

The database works out the corrections of a page and their numbers. The worker sends one code for each correction, in the given order. A code that does not fit its correction is refused. No answer, step, log line or refusal contains an earlier value.

`private.analyze_import_effects_once()` runs with the rights of its owner because only the owner of a table may analyse it. It takes no argument, reads and returns no row, and does nothing once the table has usable statistics. Prepare calls it before it stores a new attempt.

The guard gains `SELECT` and `INSERT` on the five tables, and `UPDATE` only on the attempt and on a turn. No role deletes from them. Three triggers check each step of an attempt, each outcome and each turn, also for other writers.
