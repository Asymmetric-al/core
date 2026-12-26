## AL-2567 People import corrections

| Function                                                                                                                | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.require_import_edit_values()`                                                                                  | INVOKER  | `postgres` (owner)                     |
| `private.guard_imports_migration_staged_row()`                                                                          | INVOKER  | `postgres` (owner)                     |
| `tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer)`                                             | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                                               | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                                               | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                                | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_import_cell_edits(uuid, bigint, integer, integer)`                                                         | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270357414000_al2567_plan_edits.sql` keeps the two triggers private. The server derives the tenant from the live assignment for a correction and the stored dispatch request for a check. The first command locks the assignment and People import, checks the switch and compares the observed revisions and values. The second requires the current check lease and reads only the latest values for the held file. The replaced functions keep their owners and grants.
