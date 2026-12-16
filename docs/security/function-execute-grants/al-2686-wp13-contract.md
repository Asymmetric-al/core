## AL-2686 WP13 contract

| Function                                                                        | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `apply_import_chunk(uuid,bigint)`                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `claim_import_chunk(text)`                                                      | INVOKER  | `postgres` (owner), `service_role`      |
| `commit_import(uuid,text,jsonb,text)`                                           | INVOKER  | `authenticated`, `postgres` (owner)     |
| `issue_import_upload(text,uuid)`                                                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `private.enforce_import_bindings_integrity()`                                   | DEFINER  | `postgres` (owner)                      |
| `private.enforce_import_outcomes_immutable()`                                   | INVOKER  | `postgres` (owner)                      |
| `private.enforce_import_rows_lifecycle()`                                       | DEFINER  | `postgres` (owner)                      |
| `read_import_batch(uuid,bigint)`                                                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `resume_import(uuid,text,text)`                                                 | INVOKER  | `authenticated`, `postgres` (owner)     |
| `reverse_import(uuid,text,text)`                                                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `reverse_import_chunk(uuid,bigint)`                                             | INVOKER  | `postgres` (owner), `service_role`      |
| `stage_import_chunk(uuid,bigint,bigint,bigint,jsonb,boolean)`                   | INVOKER  | `postgres` (owner), `service_role`      |
| `start_import_dry_run(uuid)`                                                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.accumulate_import_summary(jsonb,text,text,jsonb)`                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_import_chunk(uuid,uuid,bigint)`                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)`                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.archive_import_person(uuid,uuid,bigint)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.claim_import_chunk(uuid,text,uuid)`                               | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.commit_import(uuid,uuid,text,jsonb,text)`                         | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.empty_import_summary()`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_batch_status(uuid,uuid,bigint)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_enabled()`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.issue_import_upload(uuid,text,uuid)`                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.post_import_gift(uuid,uuid,bigint)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.prove_import_authority(uuid,uuid,uuid)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_batch(uuid,uuid,bigint)`                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.resume_import(uuid,uuid,text,text)`                               | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.reverse_import(uuid,uuid,text,text)`                              | DEFINER  | `authenticated`                         |
| `tenant_guard.reverse_import_chunk(uuid,uuid,bigint)`                           | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.stage_import_chunk(uuid,uuid,bigint,bigint,bigint,jsonb,boolean)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.start_import_dry_run(uuid,uuid)`                                  | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |

`reverse_import` requires the administrator's explicit `stop` or `reverse` action. The guard checks it against the locked batch and accepts a retry only for the same action in progress. The `tenant_guard` role owns the guard function and has no EXECUTE grant on it.

Migration `20270240010000_al2686_wp13_contract.sql` installs the WP13 first-import schema, private `core-imports` bucket, sealed state machine, human and worker RPC pairs, and raising owner stubs. The four worker wrappers resolve the organization from the stored batch through the postgres-owned `tenant_guard.import_batch_anchors` view. Only `service_role` receives SELECT on that view, which exposes the batch ID, tenant ID, phase, state, lease expiry and next run time. It receives no access to the private schema or underlying table. Human entry points require an explicitly selected tenant-administrator staff assignment holding `imports.commit`, and worker chunks re-prove the stored assignment under `tenant_guard.lock_live_assignment` before staging, applying, or reversing any row.
