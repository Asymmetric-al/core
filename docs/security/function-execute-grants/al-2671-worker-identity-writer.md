## AL-2671 worker identity writer

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.write_worker_identity(uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, uuid, bigint)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.set_worker_identity(uuid, uuid, text, text, text, text, text, text, text)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.commit_import(uuid, uuid, text, jsonb, text)`                                                     | DEFINER  | `authenticated`                         |
| `tenant_guard.apply_import_person_or_fund(uuid, uuid, bigint)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.import_create_person_or_fund(uuid, uuid, bigint)`                                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366000_al2671_worker_identity_writer.sql` adds `write_worker_identity`, the one function that adds a worker's legal identity. It checks no right and no request role may execute it: `set_worker_identity` and the CRM import (`apply_import_person_or_fund`) prove `safety.restrict_publication` before it is called. The other four functions are replaced in place and keep their owners and grants. `tenant_guard` owns `commit_import` but holds no `EXECUTE` on it, so the migration grants that for the replacement and takes it back in the same transaction.
