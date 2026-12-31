## AL-2576 resume a stopped import

| Function                                                                                              | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                            | INVOKER  | `postgres` (owner)                      |
| `private.imports_deletion_rule_version()`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])`                       | DEFINER  | `tenant_guard` (owner)                  |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.give_up_import(uuid, uuid, bigint)`                                                     | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_for_assignment(public.imports_migration_imports, uuid)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_has_open_request(public.imports_migration_imports, uuid)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_is_being_written(public.imports_migration_imports)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_run_revision(public.imports_migration_imports)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_still_files_duplicates(uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`                                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb)`                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.request_import_look_up(public.imports_migration_imports)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])` | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366744_al2576_resume.sql` adds a signed-in command for a member with `imports.run`. The new request has its own range of dispatch and lease numbers. The worker checks the current assignment and the range before writing. Earlier outcomes and the original confirmation stay with the same import. The replacements preserve the preceding owners and grants.

On resume, the service checks the runner’s assignment before returning match identifiers for pending writes. The API checks sight of each candidate. The import keeps evidence of earlier saves through a new handout, so Cancel stays unavailable and an immediate stop retains the counts for partly saved rows.

A field right that ends belongs to the run that lost it. `import_run_revision` names the run by the revision of its last resume, or 0 before the first one. `read_import_chunk` and `read_import_chunk_sources` hold back only the fields left out at confirmation and those the current run lost. `record_import_lost_fields` stores the run beside the field, so the evidence of an earlier run stays.
