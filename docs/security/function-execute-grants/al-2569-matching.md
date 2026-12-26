## AL-2569 matching

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.list_imports_source_namespaces(uuid)`                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_unfiled_duplicates(uuid, uuid, bigint)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_duplicates(uuid, uuid, bigint, jsonb)`                                              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)`                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.list_imports_source_namespaces(uuid)`                                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_import_chunk_sources(uuid, bigint)`                                                                | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_import_unfiled_duplicates(uuid, bigint)`                                                           | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_import_duplicates(uuid, bigint, jsonb)`                                                          | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_import_duplicates(uuid, uuid, uuid, jsonb)`                                                        | INVOKER  | `postgres` (owner), `service_role`      |

Migration `20270357366950_al2569_matching.sql` adds what a People import needs to match by source ID and to file possible duplicates. `record_data_import_columns` is dropped and created again with one more argument, `p_source_namespace_id`, which has a default. Its earlier signature no longer exists. The new entries follow the lanes that are already there. `list_imports_source_namespaces` is a human read under `imports.commit`. The three worker entries are anchored on the dispatch request and the live fencing token, and `hold_import` or `hold_import_plan` proves the stored assignment for them. `read_import_duplicates` is server-only and is anchored on the assignment of the person who asks. Its answer names records, so only the server may read it before the owner of the records says what that person may see.
