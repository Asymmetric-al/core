## AL-2543 Data Tools permissions by import command

| Function                                                                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.cancel_data_import_upload(uuid, uuid, uuid)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.count_data_import_people(uuid, uuid, jsonb)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                                | INVOKER  | `postgres` (owner), `service_role`      |
| `public.end_data_import(uuid, uuid, uuid, text)`                                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.finish_data_import_plan(uuid, uuid, uuid, integer)`                                                             | INVOKER  | `postgres` (owner)                      |
| `public.finish_data_import_upload(uuid, uuid, uuid, text, text)`                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.list_import_legal_holds(uuid)`                                                                                  | INVOKER  | `postgres` (owner)                      |
| `public.list_imports_source_namespaces(uuid)`                                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.open_data_import_plan(uuid, uuid, uuid, integer, text)`                                                         | INVOKER  | `postgres` (owner)                      |
| `public.place_import_legal_hold(uuid, uuid, text, uuid, text, date)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import(uuid, uuid)`                                                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_file(uuid, uuid)`                                                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_first_rows(uuid, uuid, uuid, integer)`                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_header(uuid, uuid, uuid, integer, integer)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_outcomes(uuid, uuid, text, integer, integer)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_plan(uuid, uuid, integer)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_problems(uuid, uuid, integer, integer)`                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)`                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_import_cell_edits(uuid, bigint, integer, integer)`                                                         | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_imports_source_namespace(uuid, uuid)`                                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_imports_switches(uuid)`                                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`                                   | INVOKER  | `postgres` (owner)                      |
| `public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.register_imports_source_namespace(uuid, text, text, text)`                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.release_import_legal_hold(uuid, uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer)`                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_data_import_plan(uuid, uuid, uuid, integer)`                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                                                    | INVOKER  | `postgres` (owner)                      |
| `public.start_data_import(uuid, uuid, text)`                                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.cancel_data_import_upload(uuid, uuid, uuid)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)`    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb)`                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.end_data_import(uuid, uuid, uuid, text)`                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.finish_data_import_plan(uuid, uuid, uuid, integer)`                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text)`                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_file(uuid, uuid, bigint, boolean)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_import_legal_holds(uuid)`                                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.list_imports_source_namespaces(uuid)`                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.place_import_legal_hold(uuid, uuid, text, uuid, text, date)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_data_import(uuid, uuid)`                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_file(uuid, uuid)`                                                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_first_rows(uuid, uuid, uuid, integer)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_outcomes(uuid, uuid, text, integer, integer)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_plan(uuid, uuid, integer)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_problems(uuid, uuid, integer, integer)`                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_imports_source_namespace(uuid, uuid)`                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_imports_switches(uuid)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.register_imports_source_namespace(uuid, text, text, text)`                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_import_legal_hold(uuid, uuid, uuid, text)`                                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.require_import_reader(tenant_guard.command_context)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_data_import(uuid, uuid, text)`                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366702_al2543_import_rights.sql` restores signed-in execution on 26 public wrappers. Four stay closed (`record_data_import_file`, `open_data_import_plan`, `stage_data_import_rows`, `finish_data_import_plan`): the background jobs replaced them, and with them a person could write a plan that no file and no check stands behind. Their guards check the selected assignment for the [right for that step](../tenant-guard.md#command-lane). The guard alone may call the new reader check. The five delegated review commands remain server-only: the server may now call the correction of problem rows, and the worker may read the corrected cells under its lease. The three review reads accept View or Prepare, as the page does, and check that again under the lock. The record of a row download asks for Prepare, like the review it is taken from. File and plan workers recheck Prepare and the import worker rechecks Run.

The member placing or releasing a Legal hold needs Run the Switch. Each append-only fact records the assignment alongside the actor and time. The list checks the same permission in the guard. Its public wrapper stays owner-only until a restricted-read audit can record each use. The first importer keeps `imports.commit`. This migration changes no role bundle.
