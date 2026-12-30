## AL-2579 Bringing held rows in

| Function                                                                                       | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.guard_first_importer_start()`                                                         | INVOKER  | `postgres` (owner)                     |
| `private.guard_imports_migration_held_row()`                                                   | INVOKER  | `postgres` (owner)                     |
| `private.ordered_held_review_rows(integer[])`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `public.bring_in_held_import_row(uuid, uuid, uuid, uuid, integer, jsonb, boolean)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.expire_held_import_rows(uuid, uuid, integer)`                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.held_review_saved(public.imports_migration_held_reviews)`                        | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_with_open_review(uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.leave_out_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, integer, uuid)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.running_heavy_job(uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
