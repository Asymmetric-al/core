## AL-2580 Import results

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.retain_import_unknown_count()`                                                         | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.import_has_unknown_rows(public.imports_migration_imports)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.import_unknown_count(public.imports_migration_imports)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_results(public.imports_migration_imports)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_saved_part(public.imports_migration_imports)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
