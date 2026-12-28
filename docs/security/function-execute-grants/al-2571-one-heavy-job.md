## AL-2571 one heavy job

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer)`                                | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer)`                          | DEFINER  | none (dropped)                          |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_waiting_import(uuid, uuid)`                                                        | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.read_waiting_import(uuid, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.start_waiting_import(uuid, uuid)`                                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.start_waiting_import(uuid, uuid)`                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.stop_import_job(uuid, uuid, text, boolean)`                                             | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.stop_import_job(uuid, uuid, text, boolean)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.list_given_up_import_starts(integer)`                                                   | INVOKER  | `postgres` (owner), `service_role`      |
| `public.request_waiting_import(uuid, uuid)`                                                     | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.request_waiting_import(uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.import_still_files_duplicates(uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.paused_import_still_writes(uuid)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.running_heavy_job(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_next_import(uuid)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.stop_import(public.imports_migration_imports, text)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357460200_al2571_one_heavy_job.sql` lets one import at a time write for each organization. Confirm takes one more argument, whether the import may wait for its turn, and the version without it is dropped. The migration also replaces `private.guard_imports_migration_import()`, `private.guard_first_importer_start()`, `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`, `tenant_guard.read_import_job(uuid, uuid)`, `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`, `tenant_guard.read_data_import(uuid, uuid)` and `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`, with their signatures, owners and grants unchanged. The Imports list keeps its existing grants and counts results once writing starts. Stopped imports appear under Needs attention.
