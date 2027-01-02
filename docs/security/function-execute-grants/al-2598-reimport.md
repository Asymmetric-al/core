## AL-2598 reimport of the same file after an Import reversal

| Function                                                                                                             | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_import_people_restrictions(uuid, uuid, uuid, integer, uuid[], integer[])`                               | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.import_new_person_restrictions(public.imports_migration_imports, integer[])`                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.import_person_restrictions(public.imports_migration_imports, uuid[])`                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_people_restrictions(uuid, uuid, uuid, uuid, integer, uuid[], integer[])`                   | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357470900_al2598_reimport.sql` adds `read_import_people_restrictions` with its wrapper and the helpers `import_person_restrictions` and `import_new_person_restrictions`. It replaces the five others with their signatures, owners and grants unchanged, so an import can restore people whom an Import reversal archived.

The check of a file finds these people by their source ID and gives each of their rows the reason `archived_by_import`. `record_import_plan_rows` accepts such a row only as one that needs a decision, for a person who is known and whom nobody can add as new, and it never takes an earlier decision over. `decide_import_review_rows` takes one decision for all of them. The server sends the number of rows it has read, and any other number, a list of rows, a single row or "add as new" changes nothing. The server sends that number only if the person who decides can open every one of these people. The assignment of that person is checked as for every other decision, under `imports.prepare`.

`read_import_chunk` says of each row whether it restores its person. That is true only for a row with this reason and the decision `use_match`. `count_writable_import_people` counts such a row also when no other value of it may be written, unless the file restricts the person and that restriction can't be saved.

Nobody is added or restored without the restrictions that any of their rows asks for. `import_person_restrictions` collects these restrictions for the named people, from the rows of the current plan that the import may write. `import_new_person_restrictions` does the same for people who aren't in Asym yet: it takes rows that add somebody, and follows the links between the rows of one person, also when the field behind such a link may not be saved. `read_import_chunk` adds the restrictions to each row that adds or restores such a person, so the worker saves them with a new person, and before an archived one is restored. `count_writable_import_people` counts none of the person's rows if one of these restrictions can't be saved.

`read_import_people_restrictions` tells the page the same restrictions, for the named people and for the named rows, and after the import the rows that restored a person. It takes the organization from the assignment, checks that assignment, and needs `imports.prepare` or `imports.view`, as the other reads of the review do. It answers only for the current plan of the named import, for at most 1,000 people and 1,000 rows at once, and leaves out everybody about whom there is nothing to tell. Another organization's person is such a person. `authenticated` can't execute it, because its answer also names people whom the reader may not see: only the server knows whom this person may open.

`public.decide_import_review_rows` carries `SET statement_timeout TO '60s'`, because one decision can be about each of the 100,000 rows a file may have, and that takes longer than the 8 seconds of an ordinary call.
