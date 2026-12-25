## AL-2558 import files

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.cancel_data_import_upload(uuid, uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_file(uuid, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_file_job(uuid, uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_file_verdict(uuid, uuid, text)`                                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_import_file_read(uuid, uuid, text)`                                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `private.guard_imports_migration_upload()`                                                           | INVOKER  | `postgres` (owner)                      |
| `private.forget_imports_migration_file_content()`                                                    | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_file(uuid, uuid, bigint, boolean)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)`         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.finish_data_import_upload(uuid, uuid, uuid, text, text)`                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.cancel_data_import_upload(uuid, uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_file(uuid, uuid)`                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_data_import_header(uuid, uuid, uuid, integer, integer)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import_file_encoding(uuid, uuid, uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_import_file_job(uuid)`                                                                  | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_import_file_verdict(uuid, text)`                                                      | INVOKER  | `postgres` (owner), `service_role`      |
| `public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb)`             | INVOKER  | `postgres` (owner), `service_role`      |
| `public.stop_import_file_read(uuid, text)`                                                           | INVOKER  | `postgres` (owner), `service_role`      |

Migration `20270357364670_al2558_import_files.sql` adds the files of an import: the upload, its File safety verdict and what the background read found. It replaces no function. The eight commands and reads for staff are under `imports.commit`. `tenant_guard.hold_import_upload` locks the import and the upload for the six that change something, checks the switch, and answers an upload of another person as if it were not there where only the person who started it may go on. `finish_data_import_upload` makes the file the file of the import through the present `tenant_guard.record_data_import_file`, in one transaction with the request for its read. `request_data_import_file_read` calls the same function when a person chooses another separator, so the import forgets its columns and its plan as it does for a new file. The worker entries take the stored dispatch request as their anchor and derive the organization from it. `tenant_guard.hold_import_file` checks the request, the lease, the import and the file for them, and proves the stored assignment of the person who asked for the read with `tenant_guard.prove_live_assignment` (AL-2259). If it is lost, the read stops as `authority_lost` and the entry does nothing else. `finish_import_file_read` also needs the live fencing token of the chunk's lease. `read_data_import_header` gives what the background read found below one row that may name the columns, for the file, the import and the read the caller names, and says so when nothing was judged. The two trigger functions are called by their triggers only. `private.forget_imports_migration_file_content()` empties `samples` and `header_reads` of an import's files when the import takes another file and when it is confirmed.
