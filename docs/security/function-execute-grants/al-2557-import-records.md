## AL-2557 import records

| Function                                                                                                  | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_data_import(uuid, uuid, text)`                                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.finish_data_import_plan(uuid, uuid, uuid, integer)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import(uuid, uuid)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_plan(uuid, uuid, integer)`                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_problems(uuid, uuid, integer, integer)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_data_import(uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.open_data_import_plan(uuid, uuid, uuid, integer, text)`                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.finish_data_import_plan(uuid, uuid, uuid, integer)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_plan(uuid, uuid, integer)`                                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_problems(uuid, uuid, integer, integer)`                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.imports_ministry_time_zone(uuid)`                                                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_imports_migration_import()`                                                                | INVOKER  | `postgres` (owner)                      |
| `private.guard_first_importer_start()`                                                                    | INVOKER  | `postgres` (owner)                      |

Migration `20270357410000_al2557_import_records.sql` adds the records of an import and these ten human commands and reads. Each opens with `tenant_guard.begin_human_command(<tenant>, 'imports.commit')`. A command writes only while the import's kind is switched on. An ID of another organization gets the same answer as an unknown one. `read_data_import_problems` answers with row numbers and with the code, column and field of each problem, never with the value of a cell. `private.imports_ministry_time_zone` reads only the time zone of the organization it is given, for the default name of a new import. `private.guard_imports_migration_import` is a trigger function. So is `private.guard_first_importer_start`, on `private.import_batches`: it refuses a batch of the first importer that would start while an import of the same organization runs. No worker function exists yet.
