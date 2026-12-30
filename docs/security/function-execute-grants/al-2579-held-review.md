## AL-2579 review of held rows

| Function                                                                                                                | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.guard_imports_migration_held_row()`                                                                            | INVOKER  | `postgres` (owner)                     |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                     |
| `public.leave_out_held_import_row(uuid, uuid, uuid, uuid, integer, integer, uuid)`                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_held_import_rows(uuid, uuid, uuid, integer, integer, integer, integer)`                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.expire_held_import_rows(uuid, uuid, integer)`                                                             | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.import_for_assignment(public.imports_migration_imports, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_history(public.imports_migration_imports, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_results(public.imports_migration_imports)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.leave_out_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, integer, uuid)`                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_held_import_rows(uuid, uuid, uuid, uuid, integer, integer, integer, integer)`                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357469950_al2579_held_review.sql` adds `read_held_import_rows` and `leave_out_held_import_row` with their wrappers. The eight other functions are replaced with their signatures, owners and grants unchanged.

Both new functions need `imports.view`, `imports.prepare` and `imports.run` together, which only Manage gives. `authenticated` can execute neither, because one gives the matched record and the other takes it: whether the person may see that record is known to the server alone. `read_held_import_rows` gives the rows of the confirmed plan that are still held while the review is open. `leave_out_held_import_row` stores one line in `public.imports_migration_held_reviews`, moves the row to `reviewed` and raises both counters. It writes no person. The guard gains `SELECT` and `INSERT` on that table and no `EXECUTE`.
