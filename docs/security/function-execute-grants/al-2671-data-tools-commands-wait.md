## AL-2671 Data Tools commands wait for their permissions

| Function                                                                                                  | Security | EXECUTE grantees (exact) |
| --------------------------------------------------------------------------------------------------------- | -------- | ------------------------ |
| `public.confirm_data_import(uuid, uuid, uuid, integer)`                                                   | INVOKER  | `postgres` (owner)       |
| `public.finish_data_import_plan(uuid, uuid, uuid, integer)`                                               | INVOKER  | `postgres` (owner)       |
| `public.list_import_legal_holds(uuid)`                                                                    | INVOKER  | `postgres` (owner)       |
| `public.list_imports_source_namespaces(uuid)`                                                             | INVOKER  | `postgres` (owner)       |
| `public.open_data_import_plan(uuid, uuid, uuid, integer, text)`                                           | INVOKER  | `postgres` (owner)       |
| `public.place_import_legal_hold(uuid, uuid, text, uuid, text, date)`                                      | INVOKER  | `postgres` (owner)       |
| `public.read_data_import(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner)       |
| `public.read_data_import_outcomes(uuid, uuid, text, integer, integer)`                                    | INVOKER  | `postgres` (owner)       |
| `public.read_data_import_plan(uuid, uuid, integer)`                                                       | INVOKER  | `postgres` (owner)       |
| `public.read_data_import_problems(uuid, uuid, integer, integer)`                                          | INVOKER  | `postgres` (owner)       |
| `public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)`                 | INVOKER  | `postgres` (owner)       |
| `public.read_imports_source_namespace(uuid, uuid)`                                                        | INVOKER  | `postgres` (owner)       |
| `public.read_imports_switches(uuid)`                                                                      | INVOKER  | `postgres` (owner)       |
| `public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)` | INVOKER  | `postgres` (owner)       |
| `public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`                     | INVOKER  | `postgres` (owner)       |
| `public.register_imports_source_namespace(uuid, text, text, text)`                                        | INVOKER  | `postgres` (owner)       |
| `public.release_import_legal_hold(uuid, uuid, uuid, text)`                                                | INVOKER  | `postgres` (owner)       |
| `public.request_data_import_plan(uuid, uuid, uuid, integer)`                                              | INVOKER  | `postgres` (owner)       |
| `public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                                      | INVOKER  | `postgres` (owner)       |
| `public.start_data_import(uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner)       |

Migration `20270357366582_al2671_data_tools_commands_wait.sql` removes `authenticated` from these Phase 30 wrappers. The first importer keeps `imports.commit`. The commands in `tenant_guard`, platform operator commands and worker grants stay as recorded in their original fragments.

The table above records the closure at AL-2671. [AL-2543](al-2543-import-rights.md) restores signed-in execution on the current signatures with each command's own Data Tools check. The public Legal hold list still awaits a restricted-read audit.
