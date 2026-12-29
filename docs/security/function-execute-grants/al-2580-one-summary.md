## AL-2580 One summary for the Imports list and the results page

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.retain_import_open_rows()`                                                             | INVOKER  | `postgres` (owner)                      |
| `public.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer)`                      | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.give_up_running_import(public.imports_migration_imports)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_unknown_rows(public.imports_migration_imports)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_results(public.imports_migration_imports)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_saved_part(public.imports_migration_imports)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_unknown_count(public.imports_migration_imports)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer)`                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.settle_import_stop(uuid, uuid, bigint, boolean, boolean)`                               | INVOKER  | none (dropped)                          |
| `tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean)`                         | DEFINER  | none (dropped)                          |

Migration `20270357468620_al2580_one_summary.sql` replaces the flag in `settle_import_stop` with separate counts for rows without a result and rows that were partly saved. The migration replaces both five-argument functions in one transaction. The rollback restores them.
