## AL-2557 import job

| Function                                                                     | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_import_job(uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_chunk(uuid, uuid, bigint)`                         | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_data_import_outcomes(uuid, uuid, text, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_data_import_outcomes(uuid, uuid, text, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_import_job(uuid)`                                               | INVOKER  | `postgres` (owner), `service_role`      |
| `public.read_import_chunk(uuid, bigint)`                                     | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_import_outcomes(uuid, bigint, jsonb)`                         | INVOKER  | `postgres` (owner), `service_role`      |

Migration `20270357352550_al2557_import_job.sql` adds the three worker entry points of the import job with their wrappers, and replaces the human command `tenant_guard.confirm_data_import` with its signature, owner and grants unchanged. Confirm now also stores the request for the first chunk. Each worker entry point takes the stored dispatch request as its anchor and derives the organization from it. `read_import_chunk` and `record_import_outcomes` also need the live fencing token of the chunk's lease. `read_data_import_outcomes` is a human read under `imports.commit`: row numbers and safe codes for the Import page.
