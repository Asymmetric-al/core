## AL-2598 reimport of the same file after an Import reversal

| Function                                                                                                             | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357470900_al2598_reimport.sql` adds no function. It replaces these five with their signatures, owners and grants unchanged, so an import can restore people whom an Import reversal archived.

The check of a file finds these people by their source ID and gives each of their rows the reason `archived_by_import`. `record_import_plan_rows` accepts such a row only as one that needs a decision, for a person who is known and whom nobody can add as new, and it never takes an earlier decision over. `decide_import_review_rows` takes one decision for all of them. The server sends the number of rows it has read, and any other number, a list of rows, a single row or "add as new" changes nothing. The server sends that number only if the person who decides can open every one of these people. The assignment of that person is checked as for every other decision, under `imports.prepare`.

`read_import_chunk` says of each row whether it restores its person. That is true only for a row with this reason and the decision `use_match`. `count_writable_import_people` counts such a row also when no other value of it may be written, unless the file restricts the person and that restriction can't be saved.

`public.decide_import_review_rows` carries `SET statement_timeout TO '60s'`, because one decision can be about each of the 100,000 rows a file may have, and that takes longer than the 8 seconds of an ordinary call.
