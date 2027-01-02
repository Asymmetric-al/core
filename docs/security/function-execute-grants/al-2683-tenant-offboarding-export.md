## AL-2683 WP10 tenant offboarding export

| Function                                                                                 | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `platform.claim_tenant_offboarding_step(uuid)`                                           | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text)`  | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.resume_tenant_offboarding_export(uuid, text)`                                  | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb)`                     | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.start_tenant_offboarding_export(uuid, uuid, text, text)`                       | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.tenant_offboarding_entries(uuid, integer)`                                     | DEFINER  | `authenticated`, `postgres` (owner) |
| `platform.tenant_offboarding_exports(uuid)`                                              | DEFINER  | `authenticated`, `postgres` (owner) |
| `public.claim_tenant_offboarding_step(uuid)`                                             | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text)`    | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.resume_tenant_offboarding_export(uuid, text)`                                    | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb)`                       | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.start_tenant_offboarding_export(uuid, uuid, text, text)`                         | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.tenant_offboarding_entries(uuid, integer)`                                       | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.list_tenant_offboarding_exports(uuid)`                                           | INVOKER  | `authenticated`, `postgres` (owner) |
| `public.read_offboarding_export_for_download(uuid)`                                      | DEFINER  | `authenticated`, `postgres` (owner) |
| `private.hold_offboarding_export(uuid, uuid)`                                            | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_digest_state_fits(jsonb, bigint)`                                   | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_progress_fits(jsonb, bigint, bigint)`                               | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_archive_part_key(uuid, uuid, bigint)`                               | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_archive_parts_fit(uuid, uuid, jsonb, bigint)`                       | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_cms_scope(oid, text, integer)`                                      | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_export_json(public.tenant_offboarding_exports)`                     | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_files_page(uuid, jsonb)`                                            | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_key_columns(oid)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_manifest(public.tenant_offboarding_exports)`                        | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_omitted_columns(text)`                                              | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_reason(text)`                                                       | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_ordinary_pictures(uuid)`                                            | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_ordinary_mail(uuid)`                                                | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_excluded_dispatches(uuid)`                                          | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_care_tasks(uuid)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_row_filter(text)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_folders(uuid)`                                                      | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_key_refusal(uuid, text, text)`                                      | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_refused_file(text, text, text)`                                     | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_rows_page(text, uuid, jsonb)`                                       | INVOKER  | `postgres` (owner)                  |
| `private.offboarding_sources()`                                                          | INVOKER  | `postgres` (owner)                  |
| `private.password_proof_is_recent()`                                                     | INVOKER  | `postgres` (owner)                  |
| `private.plan_offboarding_steps(public.tenant_offboarding_exports)`                      | INVOKER  | `postgres` (owner)                  |
| `private.record_offboarding_event(public.tenant_offboarding_exports, uuid, text, jsonb)` | INVOKER  | `postgres` (owner)                  |

Migration `20270357366971_al2683_tenant_offboarding_export.sql` adds the export of a closed organization.
Each `platform` command first checks the operator list and the second factor. Its `public` wrapper
runs as the caller and adds no right.
`read_offboarding_export_for_download` is the one function here that a person who is not an operator
may use. It answers only the recipient the export names, while the export is `ready` and the
organization `closed`, after a password sign-in of the last ten minutes, and never to a login that
is banned or deleted. Everyone else gets nothing.
It checks no membership, because a closed organization admits none.
