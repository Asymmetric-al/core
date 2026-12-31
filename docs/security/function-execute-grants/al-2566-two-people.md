## AL-2566 Two people on one draft

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.import_history(public.imports_migration_imports, uuid)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_reading_changed(public.imports_migration_imports)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366747_al2566_two_people.sql` keeps the owner, the signature and the grants of the five functions it replaces. `record_data_import_columns` also keeps finished choices before the columns are confirmed. It registers a new source system in the same step, after its check of the revision, so a refused choice leaves no source behind. The same choice again changes nothing. `confirm_data_import_file_encoding` records who confirmed the letters and raises the revision once. `read_data_import` adds the steps of the import from `import_history`, which only the guard may execute. A name goes through the existing protected-name policy, and no step holds a cell value. `confirm_data_import` and `request_data_import_plan` change nothing while `import_reading_changed` says that the picked header row or separator isn't the one the rows were checked with.
