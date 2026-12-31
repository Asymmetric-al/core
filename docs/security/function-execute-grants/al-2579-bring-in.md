## AL-2579 Bringing held rows in

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_first_importer_start()`                                                                                  | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_held_row()`                                                                            | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                      |
| `private.import_reversal_deadline(timestamp with time zone)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.imports_deletion_rule_version()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.ordered_held_review_rows(integer[])`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.bring_in_held_import_row(uuid, uuid, uuid, uuid, integer, jsonb, boolean)`                                      | INVOKER  | `postgres` (owner), `service_role`      |
| `public.give_up_held_review(uuid, uuid, bigint)`                                                                        | INVOKER  | `postgres` (owner), `service_role`      |
| `public.list_given_up_import_starts(integer)`                                                                           | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_held_review(uuid, uuid, bigint, boolean)`                                                                  | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_held_review_status(uuid, uuid, uuid, integer)`                                                             | INVOKER  | `postgres` (owner), `service_role`      |
| `public.settle_held_review(uuid, uuid, bigint, jsonb, text)`                                                            | INVOKER  | `postgres` (owner), `service_role`      |
| `public.stop_held_review(uuid, uuid, uuid, integer, uuid)`                                                              | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean)`                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.expire_held_import_rows(uuid, uuid, integer)`                                                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.give_up_held_review(uuid, uuid, bigint)`                                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.held_review_row(public.imports_migration_held_rows, jsonb, text[], jsonb)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.held_review_saved(public.imports_migration_held_reviews)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_held_review(uuid, uuid, bigint, boolean, boolean)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_held_row_write(uuid, uuid, bigint, uuid, integer, uuid, integer)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_for_assignment(public.imports_migration_imports, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_people_saved(public.imports_migration_imports)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_results(public.imports_migration_imports)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_with_open_review(uuid)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_wrote(public.imports_migration_imports)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.leave_out_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, integer, uuid)`                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_held_import_rows(uuid, uuid, uuid, uuid, integer, integer, integer, integer)`                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_held_review(uuid, uuid, bigint, boolean)`                                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_held_review_status(uuid, uuid, uuid, uuid, integer)`                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_people(uuid, uuid, uuid, uuid, uuid, integer)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.release_held_review(public.imports_migration_imports, uuid, text, integer)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_waiting_import(uuid, uuid)`                                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.running_heavy_job(uuid)`                                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.settle_held_review(uuid, uuid, bigint, jsonb, text)`                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_held_review(uuid, uuid, uuid, uuid, integer, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.store_held_review(public.imports_migration_imports, public.imports_migration_held_rows, jsonb)`           | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366757_al2579_bring_held_rows_in.sql` lets a reviewer bring held rows of a confirmed People import in, one after another, by the job that writes an import. It adds fourteen functions in `tenant_guard`, six of them with a wrapper in `public`, and two helpers in `private`.

`bring_in_held_import_row` records the request, `stop_held_review` takes back the rows that are not written yet, and `read_held_review_status` says how far the request is. All three need `imports.view`, `imports.prepare` and `imports.run` together, which only Manage gives. A row that replaces a value needs `imports.replace_values` too. `authenticated` can execute none of them, because a request names the matched record of each row: whether the person may see that record is known to the server alone.

`read_held_review`, `settle_held_review` and `give_up_held_review` belong to the job. The first two need its lease with the current fencing token, and ask for the rights of the person who made the request again before each row. `give_up_held_review` closes a request whose job did not come back.

Only `tenant_guard` can execute the other new functions. All others are replaced with their signatures, owners and grants unchanged.
