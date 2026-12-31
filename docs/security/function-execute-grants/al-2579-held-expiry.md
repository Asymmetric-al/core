## AL-2579 held rows left out after their review time

| Function                                                                                                                | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                     |
| `public.expire_held_import_rows(uuid, uuid, integer)`                                                                   | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.expire_held_import_rows(uuid, uuid, integer)`                                                             | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.import_for_assignment(public.imports_migration_imports, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_results(public.imports_migration_imports)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_review_ended(public.imports_migration_imports, timestamptz)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_review_ends_at(public.imports_migration_imports)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357366751_al2579_held_expiry.sql` adds `expire_held_import_rows` with its wrapper and the two helpers that know when a review ends. The five other functions are replaced with their signatures, owners and grants unchanged.

`import_review_ends_at` takes the end of a review from the stored finish time through the everyday file rule of `private.imports_deletion_date`. `import_review_ended` is the one place that compares it with a moment. `expire_held_import_rows` reads its organization from a stored dispatch request of the imports area and refuses another organization's request. It takes the oldest due import of the entered organization, moves up to 1,000 rows that are still held on its confirmed plan to left out and adds them to `expired_count`. It deletes nothing and nothing schedules it. The guard gains `UPDATE` of the column `state` on `public.imports_migration_held_rows`.
