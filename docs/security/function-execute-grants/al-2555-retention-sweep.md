## AL-2555 the Retention sweep

| Function                                                                             | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------------------ | -------- | -------------------------------------------------- |
| `platform.change_imports_sweep(text, text, text, integer)`                           | DEFINER  | `postgres` (owner), `authenticated`                |
| `platform.imports_sweep_settings()`                                                  | DEFINER  | `postgres` (owner), `authenticated`                |
| `private.imports_deletion_date(public.imports_migration_retention_class, jsonb)`     | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.imports_deletion_rule_version()`                                            | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.imports_sweep_modes()`                                                      | INVOKER  | `postgres` (owner)                                 |
| `private.imports_sweep_state()`                                                      | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.imports_tenant_closed_at(uuid)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.record_imports_class_reports(public.imports_migration_retention_class[])`   | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `public.admin_workflow_run_summaries()`                                              | DEFINER  | `postgres` (owner), `authenticated`                |
| `public.change_imports_sweep(text, text, text, integer)`                             | INVOKER  | `postgres` (owner), `authenticated`                |
| `public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer)`             | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.finish_import_sweep(uuid, bigint)`                                           | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.import_sweep_cadences()`                                                     | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.imports_sweep_settings()`                                                    | INVOKER  | `postgres` (owner), `authenticated`                |
| `public.report_import_sweep_page(uuid, bigint)`                                      | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.request_import_sweeps(integer)`                                              | INVOKER  | `postgres` (owner), `service_role`                 |
| `tenant_guard.count_undeleted_artifacts(uuid, uuid[])`                               | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)`                         | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.finish_import_sweep(uuid, uuid, bigint)`                               | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.hold_import_sweep(uuid, uuid, bigint)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                 | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.report_import_sweep_page(uuid, uuid, bigint)`                          | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid)`                        | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `tenant_guard.sweep_sources()`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`                 |

Migration `20270357365580_al2555_retention_sweep.sql` adds the one sweep that will delete what an import no longer needs. It ships in report-only mode. `platform.change_imports_sweep` is the only function that changes the pause or a mode. It is a platform operator's command and refuses to set a class to deleting until a report-only run with the present date rules has seen the class and finished. A mode holds only for the version of the rules it was set for. `private.imports_deletion_date` is the only function that computes a deletion date. `tenant_guard.delete_sweep_piece` is the only function that deletes an artifact. No client or service role can call it: only the worker entry `tenant_guard.delete_import_sweep_artifact` does, after `tenant_guard.sweep_answers` has said yes under the lock on the import. The worker entries take a dispatch request and its fencing token and return identifiers and counts, never a value from a file. It also replaces `public.admin_workflow_run_summaries` with the same text and one more condition: the Workflows page of a ministry shows no sweep and no job of a Legal hold. Its signature, owner and grants stay as they were.
