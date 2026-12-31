## AL-2569 same file: repeated people and shared addresses

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.analyze_import_rows_once()`                                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_first_name_agrees(text, text, text, text)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_imports_migration_import()`                                                                              | INVOKER  | `postgres` (owner)                      |
| `private.guard_imports_migration_staged_row()`                                                                          | INVOKER  | `postgres` (owner)                      |
| `private.import_address_key(text)`                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.imports_deletion_rule_version()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.decide_import_address_holder(uuid, uuid, uuid, uuid, integer, integer, integer)`                                | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.address_people(uuid, text, uuid, integer, text[])`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.decide_import_address_holder(uuid, uuid, uuid, uuid, uuid, integer, integer, integer)`                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)`    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.finish_import_plan(uuid, uuid, bigint)`                                                                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.import_duplicate_pairs(public.imports_migration_imports)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_peer_records(uuid, text, uuid, integer, text, integer)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_row_own_group(public.imports_migration_staged_rows)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_row_wants_address(text, jsonb, jsonb, text)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_still_files_duplicates(uuid, uuid)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.keep_address_holders(uuid, text, uuid, integer, integer, text[], integer, uuid)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.link_address_slice(uuid, text, uuid, integer, integer, text, text, integer, uuid)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`                                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_unfiled_duplicates(uuid, uuid, bigint)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_duplicates(uuid, uuid, bigint, jsonb)`                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.relate_address_rows(uuid, text, uuid, integer, text[])`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.relate_source_rows(uuid, text, uuid, integer, integer[])`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.set_address_roles(uuid, text, uuid, integer, text[], integer, boolean)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.unfiled_import_rows(public.imports_migration_imports)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357469970_al2569_same_file.sql` links the rows of one file that name the same person, and gives an email address that several of them use one holder.

`decide_import_address_holder` is the one new command, with a wrapper in `public`. It records which row keeps the address and needs `imports.prepare`. It follows the lane of `decide_import_review_rows`: only the server calls it, with the person it has signed in.

`private.analyze_import_rows_once` is the one new function that runs with the rights of `postgres`. It takes no argument and returns nothing. It analyses the staging table once, while that table has no statistics yet, because `tenant_guard` may not do so. Only `tenant_guard` can execute it.

The other new functions are steps of the check inside the database: `import_address_key`, `address_people`, `import_duplicate_pairs`, `import_peer_records`, `import_row_own_group`, `import_row_wants_address`, `keep_address_holders`, `link_address_slice`, `relate_address_rows`, `relate_source_rows` and `set_address_roles`. Only `tenant_guard` can execute them. `private.crm_first_name_agrees` was there before and `tenant_guard` can now execute it. All others are replaced with their signatures, owners and grants unchanged.
