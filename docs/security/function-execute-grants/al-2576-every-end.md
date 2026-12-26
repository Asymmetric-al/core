## AL-2576 every import comes to an end

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.end_data_import(uuid, uuid, uuid, text)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer)`  | INVOKER  | `tenant_guard` (owner)                  |
| `tenant_guard.stop_claimed_import(uuid, uuid, bigint, text)`                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.stop_claimed_import(uuid, bigint, text)`                                    | INVOKER  | `postgres` (owner), `service_role`      |
| `public.settle_import_stop(uuid, bigint, boolean, boolean)`                         | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean)`             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.give_up_import(uuid, bigint)`                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.give_up_import(uuid, uuid, bigint)`                                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.list_given_up_import_starts(integer)`                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.ask_import_to_stop(public.imports_migration_imports, text)`           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.give_up_running_import(public.imports_migration_imports)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_chunk_size(public.imports_migration_imports)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_open_request(public.imports_migration_imports, uuid)`      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_unknown_rows(public.imports_migration_imports)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_is_being_written(public.imports_migration_imports)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_person_name(uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_import_look_up(public.imports_migration_imports)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.paused_import_still_writes(uuid)`                                     | INVOKER  | none (dropped)                          |
| `tenant_guard.stop_import(public.imports_migration_imports, text)`                  | INVOKER  | none (dropped)                          |

Migration `20270357406000_al2576_every_end.sql` gives every People import an end: canceled, stopped after a batch, without the right to go on, with its kind switched off, or given up after repeated failures. `public.list_given_up_import_starts(integer)` stays INVOKER and still reads the dispatch ledger alone; it now names a request that was given up at any batch. The migration also replaces `private.guard_imports_migration_import()`, `private.guard_first_importer_start()`, `private.imports_deletion_rule_version()`, `tenant_guard.running_heavy_job(uuid)`, `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`, `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`, `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`, `tenant_guard.read_data_import(uuid, uuid)`, `tenant_guard.read_import_job(uuid, uuid)`, `tenant_guard.read_import_chunk(uuid, uuid, bigint)`, `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`, `tenant_guard.read_waiting_import(uuid, uuid)`, `tenant_guard.start_waiting_import(uuid, uuid)`, `tenant_guard.stop_import_job(uuid, uuid, text, boolean)` and `tenant_guard.request_waiting_import(uuid, uuid)`, with their signatures, owners and grants unchanged.
