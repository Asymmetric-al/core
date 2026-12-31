## AL-2584 results of an import: people and downloads

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_import_people(uuid, uuid, uuid, uuid, integer)`                                                            | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.import_history(public.imports_migration_imports, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_people_saved(public.imports_migration_imports)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_people(uuid, uuid, uuid, uuid, uuid, integer)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366754_al2584_results.sql` adds `read_import_people` with its wrapper and the helper `import_people_saved`. The six other functions are replaced with their signatures, owners and grants unchanged.

`authenticated` can't execute `read_import_people`, because its answer also names people whom the reader may not see: only the server knows whom this person may open.
