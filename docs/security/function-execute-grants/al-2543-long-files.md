## AL-2543 long files: checked import counts and the status an import shows

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                      | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.count_import_people(public.imports_migration_imports)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `private.imports_deletion_rule_version()`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_sources()`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.shown_import_status(public.imports_migration_imports)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357468400_al2543_long_files.sql` maintains totals for the checked revision under the import lock. The reader still checks the assignment and reads matches live. `shown_import_status` is new: it gives the list and the page of an import one status, and an import whose file can't be read any more is a draft that waits for another file. The other functions keep their signatures, owners and grants.
