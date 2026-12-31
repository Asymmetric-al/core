## AL-2566 Discard a draft

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                      | INVOKER  | `postgres` (owner)                      |
| `private.imports_deletion_rule_version()`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.name_import_step()` (trigger)                                                          | INVOKER  | `postgres` (owner)                      |
| `private.remove_discarded_import_file(uuid, text, uuid, text)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.discard_data_import(uuid, uuid, uuid, integer)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer)`            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.discard_data_import(uuid, uuid, uuid, integer)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.draft_discard_due(public.imports_migration_imports)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.end_import_draft(public.imports_migration_imports, uuid, uuid)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_history(public.imports_migration_imports, uuid)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_plan(uuid, uuid, integer)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.rename_data_import(uuid, uuid, uuid, integer, text)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.report_import_sweep_page(uuid, uuid, bigint)`                                     | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_sources()`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366746_al2566_discard_drafts.sql` adds the Prepare command, its public wrapper and two invoker helpers for the guard. The daily report and the human command each lock the import before ending a draft, and neither ends one under a Legal hold. A trigger on the steps stores which change a step was, because the rows and the file that would show it are deleted later. Existing function owners and grants stay the same. The rollback refuses to remove the history of a discard.
