## AL-2561 review plan

| Function                                                                                            | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_data_import_rows(uuid, uuid, uuid, integer, text, text, jsonb)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_rows(uuid, uuid, integer, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_plan_job(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.open_import_plan(uuid, uuid, bigint, text)`                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.finish_import_plan(uuid, uuid, bigint)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_import_plan(uuid, uuid, text)`                                                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.request_data_import_plan(uuid, uuid, uuid, integer)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.decide_data_import_rows(uuid, uuid, uuid, integer, text, text, jsonb)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_rows(uuid, uuid, integer, text, text, text, text, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_import_plan_job(uuid)`                                                                 | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_import_plan_chunk(uuid, bigint)`                                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `public.open_import_plan(uuid, bigint, text)`                                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `public.stage_import_plan_rows(uuid, bigint, integer, jsonb)`                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_import_plan_rows(uuid, bigint, jsonb)`                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `public.finish_import_plan(uuid, bigint)`                                                           | INVOKER  | `postgres` (owner), `service_role`      |
| `public.stop_import_plan(uuid, text)`                                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `private.guard_imports_migration_import()`                                                          | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_staged_row()`                                                      | INVOKER  | `postgres` (owner)                      |

Migration `20270357358000_al2561_review_plan.sql` adds the check of an import as a job, the eight review groups and the decisions. The first five functions are replaced with their signature, owner and grants unchanged. The human commands ask for a check and decide rows; the human read gives the rows of a group. All three are under `imports.commit`. Each worker entry point takes the stored dispatch request as its anchor and derives the organization from it. All but `read_import_plan_job` and `stop_import_plan` also need the live fencing token of the chunk's lease. The two trigger functions are called by their triggers only.
