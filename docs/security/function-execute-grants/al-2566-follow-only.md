## AL-2566 Follow an import

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.import_for_assignment(public.imports_migration_imports, uuid)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_mapping_choices(public.imports_migration_mapping_versions)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.describe_import_upload(uuid, uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_file(uuid, uuid)`                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_first_rows(uuid, uuid, uuid, integer)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_file_job(uuid, uuid)`                                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_file_values(uuid, uuid, uuid, uuid, uuid, text, integer, integer)`                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.read_import_file_values(uuid, uuid, uuid, uuid, text, integer, integer)`                                | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.read_data_import_plan(uuid, uuid, integer)`                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_data_import(uuid, uuid, text)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.cancel_data_import_upload(uuid, uuid, uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366713_al2566_follow_only.sql` adds `import_for_assignment`, `import_mapping_choices` and both entries for `read_import_file_values`. Existing grants stay the same. The import reader resolves the starter through the existing protected-name policy.

`import_for_assignment` decides which fields of an import the selected assignment gets. The import reader and every import command a signed-in person can call answer with it, first and repeated.

- Prepare gets the record without its three internal write markers. No direct answer carries the file name, headings, samples, sheet names or cell values.
- Without Prepare the answer is the name, status, revision, counts and times. Confirm and End also return `file_id`, `file_name`, `file_type`, `file_bytes`, `mapping_version`, `checking_profile_id` and `acting_profile_id` as null, because the API reads those keys. Confirm fills `acting_profile_id` only while it returns a request to send, because the API sends that request in this person's name.

View with Run gets the facts of the check only while a finished check waits for Confirm: the current file, profile and mapping version, the mapped field keys, and the time and authorship of an override. They let Confirm compare the plan with the immutable mapping version. Before a check and after Confirm this role reads the same as View. The database compares the sheet name and sends no samples, column headers or rules.

Prepare gets every field left out of an import. The person who confirmed, while they hold Run, gets the fields they agreed to leave out. View alone and other colleagues without Prepare get none.

Only the server calls `read_import_file_values`. The wrapper derives the organization from the selected assignment. The guard checks that the assignment still belongs to the caller, has Prepare and can read the current upload of the requested import. It gives the server the file name, mapping and reading history, a header or the first rows. The server applies Manage or Admin, field permissions and Hide values before sending the answer. The worker still reads its samples and sheets through `read_import_file_job`.
