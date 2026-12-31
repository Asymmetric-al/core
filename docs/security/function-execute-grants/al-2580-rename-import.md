## AL-2580 Rename an import

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.imports_deletion_rule_version()`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.rename_data_import(uuid, uuid, uuid, integer, text)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.import_last_rename(public.imports_migration_imports)`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.rename_data_import(uuid, uuid, uuid, integer, text)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366745_al2580_rename_import.sql` adds `rename_data_import`, its wrapper and `import_last_rename`. It replaces the two readers and the sweep's list with their owners and grants unchanged. The command needs View, Prepare and Run together. The readers add the version of the name, who gave it and when, and no name for a protected person. The rollback removes the command and its record only while nobody has renamed an import.
