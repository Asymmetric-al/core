## AL-2566 Follow an import

| Function                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_data_import(uuid, uuid)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_file(uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_plan(uuid, uuid, integer)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357461100_al2566_follow_only.sql` preserves grants and checks the selected assignment before returning file and plan details. The import reader resolves the starter through the existing protected-name policy. View with Run can compare the current file, profile, field catalogue and plan against the immutable mapping version. The database compares the sheet name and sends no samples, column headers or rules. Confirm and End require the same three capabilities for the file name on first execution and replay.
