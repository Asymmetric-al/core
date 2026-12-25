## AL-2568 add only

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_staged_row()`                                                                          | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`                                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357364660_al2568_add_only.sql` adds no function. It replaces these ten with their signatures, owners and grants unchanged, so a People import can also write to people who are already in Asym. `read_import_chunk` also hands out the rows that write to a matched person, with the record and the revision the check saw, and `read_import_chunk_sources` gives the source ID of those rows. `record_import_outcomes` accepts only an outcome that fits the group of the row and counts a row that moved to "kept" in the same transaction. `confirm_data_import` accepts a plan without a new person when it fills somebody in. The two review readers list a kept row under "kept". The two functions of the check store and read what each column means and a digest of the household ID. The two trigger functions are called by their triggers only.
