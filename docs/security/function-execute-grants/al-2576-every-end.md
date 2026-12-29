## AL-2576 every import comes to an end

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_first_importer_start()`                                                          | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_import()`                                                      | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_staged_row()`                                                  | INVOKER  | `postgres` (owner)                      |
| `private.imports_deletion_rule_version()`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workflow_dispatch_summaries()`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.admin_workflow_run_summaries()`                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`         | INVOKER  | `postgres` (owner)                      |
| `public.end_data_import(uuid, uuid, uuid, text)`                                                | INVOKER  | `postgres` (owner)                      |
| `public.give_up_import(uuid, uuid, bigint)`                                                     | INVOKER  | `postgres` (owner), `service_role`      |
| `public.list_given_up_import_starts(integer)`                                                   | INVOKER  | `postgres` (owner), `service_role`      |
| `public.settle_import_stop(uuid, uuid, bigint, boolean, boolean)`                               | INVOKER  | `postgres` (owner), `service_role`      |
| `public.stop_claimed_import(uuid, uuid, bigint, text)`                                          | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.admin_workflow_run_summaries(uuid)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.ask_import_to_stop(public.imports_migration_imports, text)`                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.give_up_import(uuid, uuid, bigint)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.give_up_running_import(public.imports_migration_imports)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_chunk_size(public.imports_migration_imports)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_open_request(public.imports_migration_imports, uuid)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_unknown_rows(public.imports_migration_imports)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_is_being_written(public.imports_migration_imports)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_person_name(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_still_files_duplicates(uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)`                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_job(uuid, uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_waiting_import(uuid, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb)`                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.request_import_look_up(public.imports_migration_imports)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_waiting_import(uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.running_heavy_job(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean)`                         | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.start_waiting_import(uuid, uuid)`                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_claimed_import(uuid, uuid, bigint, text)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_import_job(uuid, uuid, text, boolean)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.unfiled_import_rows(public.imports_migration_imports)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.paused_import_still_writes(uuid)`                                                 | INVOKER  | none (dropped)                          |
| `tenant_guard.stop_import(public.imports_migration_imports, text)`                              | INVOKER  | none (dropped)                          |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)`                | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)`          | DEFINER  | none (dropped)                          |

Migration `20270357366649_al2576_every_end.sql` records how an import ended. A worker can only record outcomes for rows handed out under its lease. The Imports list includes failed runs in the Needs attention filter. An import that is still stopping remains on the full list only.

Confirm accepts the rows omitted at confirmation as its last argument. The seven-argument functions are replaced in the same transaction. The rollback restores those functions and the previous list filter.

Only the owner can execute the public Confirm and End wrappers until the member permissions exist.
