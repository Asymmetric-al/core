## AL-2543 checked import counts for long files

| Function                                                                               | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.guard_imports_migration_import()`                                             | INVOKER  | `postgres` (owner)                     |
| `tenant_guard.count_import_people(public.imports_migration_imports)`                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `private.imports_deletion_rule_version()`                                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.sweep_sources()`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270357468600_al2543_long_files.sql` maintains totals for the checked revision under the import lock. The reader still checks the assignment and reads matches live. The function signatures, owners and grants stay the same.
