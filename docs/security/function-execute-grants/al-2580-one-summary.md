## AL-2580 Import results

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

`settle_import_stop` takes the number of rows without a result and of partly saved rows in place of one flag. The five-argument functions are replaced in the same transaction, and the rollback restores them.
