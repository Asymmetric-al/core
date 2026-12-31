## AL-2575 replace the values of a column

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_imports_migration_import()`                                                                      | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_plan_needs(jsonb)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                                                            | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_job(uuid, uuid)`                                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.resume_data_import(uuid, uuid, uuid, integer, jsonb)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366757_al2575_replace_values.sql` adds one function, `import_plan_needs`. It turns the content of a checked plan into the rights the import needs and reads nothing else. The other eleven functions are replaced with the same owner, security and grants, and no public function is added.

`set_data_import_column_mode` takes Replace only from a person who holds `imports.prepare` and `imports.replace_values`, and never for a column that holds a restriction, also when it is called directly. Whether another field holds one value is known to its owner, so the API and the worker decide that. `confirm_data_import` and `resume_data_import` ask for every right of the plan. `hold_import` asks for them again at each step of the worker until the import has ended, for the assignment that confirmed or continued it. `read_data_import` and `count_data_import_people` give the number of existing values that will change to people who prepare or run, only before Confirm.

These numbers are totals of the whole file and the same for everybody who gets them. The database does not know who may edit which field of a person, because the owner of those rights is not in this database. So a direct call also gives the total of a field that the caller may not edit. That total names no person, no row and no value. The server leaves out the totals of the columns that this person's Confirm does not write.

`record_data_import_columns` keeps a stored choice, Replace or Ignore, only while the import has the same file and the same column goes to the same field. Another file, another sheet or another field forgets it, so a person who may only prepare an import cannot carry a colleague's Replace into other data.

`private.guard_imports_migration_import` keeps the numbers of the last check when another check takes its place, as `replaces` in `replaced_counts`. It takes them only from the stored counts of the plan it replaces. `read_data_import` gives them to the same people and for the same time as the numbers of the present check, and takes them out of the import for everybody else.
