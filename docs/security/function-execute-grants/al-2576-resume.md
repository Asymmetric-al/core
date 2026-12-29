## AL-2576 resume a stopped import

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                      |
| `private.imports_deletion_rule_version()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])`                                         | DEFINER  | `tenant_guard` (owner)                  |
| `tenant_guard.give_up_import(uuid, uuid, bigint)`                                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_open_request(public.imports_migration_imports, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_is_being_written(public.imports_migration_imports)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_still_files_duplicates(uuid, uuid)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.request_import_look_up(public.imports_migration_imports)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])`                   | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357469100_al2576_resume.sql` adds a signed-in command for a member with `imports.run`. The new request has its own range of dispatch and lease numbers. The worker checks the current assignment and the range before writing. Earlier outcomes and the original confirmation stay with the same import. The replacements preserve the preceding owners and grants.
