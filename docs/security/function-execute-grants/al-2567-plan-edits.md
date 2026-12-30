## AL-2567 plan edits: corrections of an import

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_import_plan_edit()`                                                                                      | INVOKER  | `postgres` (owner)                      |
| `private.imports_deletion_rule_version()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_sources()`                                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.standing_legal_holds(uuid, text, uuid)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `private.require_import_edit_values()`                                                                                  | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_staged_row()`                                                                          | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer)`                                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                                | INVOKER  | `postgres` (owner)                      |
| `public.read_import_cell_edits(uuid, bigint, integer, integer)`                                                         | INVOKER  | `postgres` (owner)                      |

Migration `20270357366665_al2567_plan_edits.sql` keeps the triggers private. Both public wrappers remain owner only until the permissions are available. The server derives the tenant from the live assignment for a correction and the stored dispatch request for a check. The first command locks the assignment and People import, checks the switch and compares the observed revisions and values. The second requires the current check lease. It reads the last reviewed plan’s effective edits and exclusions from the same import. The replaced functions keep their owners and grants.

A recheck verifies the held file digest and mapping. Switching to a different sheet name clears the reviewed plan. A replacement file can reuse a correction or exclusion only where the original cells, reading flags and mapped columns match. The staged reference keeps the original edit’s row and revision. Changing that mapping with saved corrections or exclusions needs explicit acknowledgement at the observed revision. Request fingerprints derived from cell text expire with the values. Undo names the exact correction and must still own the current revision. The down migration temporarily grants the function owner schema CREATE and revokes it in the same transaction.
