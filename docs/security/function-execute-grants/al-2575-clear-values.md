## AL-2575 clear the values of a column's field

| Function                                                                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.guard_imports_migration_import()`                                                              | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.import_clears_confirmed(public.imports_migration_imports)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_plan_needs(jsonb)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_history(public.imports_migration_imports, uuid)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import(uuid, uuid)`                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb)`                              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366761_al2575_clear_values.sql` adds one human command and one helper. The eleven other functions are replaced with the same owner, security and grants.

`set_data_import_column_clear` adds, confirms or takes back the Clear of one column's field. It enters the organization, locks the live assignment and then the import, and compares the import revision and the plan revision that the person saw. All three actions need `imports.prepare`. Adding and confirming also need `imports.clear_values`, and the refusal comes before the import is read. A column that holds a restriction is refused, also when the command is called directly. Which other fields can be cleared is known to their owner, so the API, the check and the worker decide that.

A confirmation takes only the number that the last check stored. It expires if the people counted for that field change, even when the number stays the same or the original people return. Matching a second row to someone already counted keeps the confirmation.

The review counts keep a fingerprint of the distinct people for each Clear and the revision when that group last changed. The fingerprint stays in staging. Neither the answers to readers nor the confirmation history include it. Confirm freezes the decisions, so the worker can use the confirmation without counting again.

`confirm_data_import` asks for every right of the plan first, then for the confirmation of each Clear that will be written. A new check, a Clear that was taken back and one that was added again have no confirmation. `resume_data_import` and each step of the worker ask for the right again.

`read_data_import` and `count_data_import_people` give the number of values that will be cleared to people who prepare or run, only before Confirm. Like the numbers of Replace, they are totals of the whole file: they name no person, no row and no value.

`private.guard_imports_migration_import` takes the counts of the last check along when a step of a Clear raises the revision, as it does for a corrected cell, because no row moves. It finds the step that the command recorded for exactly that revision. After every other change it counts all rows again.
