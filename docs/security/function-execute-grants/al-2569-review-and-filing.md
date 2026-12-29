## AL-2569 Review and filing

| Function                                                                                                                | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.guard_imports_migration_staged_row()`                                                                          | INVOKER  | `postgres` (owner)                     |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                     |
| `tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)`    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.ask_import_to_stop(public.imports_migration_imports, text)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`     |

`20270357468200_al2569_review_and_filing.sql` keeps the signatures, owners and grants. The row decision accepts a single choice from the current plan through its existing JSON argument. A lost right ends duplicate filing without changing the result of the import. The rollback restores the previous definitions before either change has stored evidence.
