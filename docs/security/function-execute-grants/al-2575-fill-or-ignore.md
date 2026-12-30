## AL-2575 fill empty only, or ignore a column

| Function                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import(uuid, uuid)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                     | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357469700_al2575_fill_or_ignore.sql` adds one human command under `imports.prepare`. It enters the organization, locks the live assignment and then the import, and compares the import revision and the plan revision that the person saw. It never lets a restriction column be ignored, also when it is called directly. `read_import_plan_chunk` keeps its owner and grants. It also gives the check the list of ignored columns and the values that only find a person. The run-only view in `read_data_import` includes the Ignore choice alongside the field key without headings or values. The import step stores the plan revision, column number and choice for retries.
