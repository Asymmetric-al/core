## AL-2560 columns step

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`              | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`        | DEFINER  | none (dropped)                          |
| `public.record_import_lost_fields(uuid, bigint, jsonb)`                                | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb)`                    | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357405000_al2560_columns_step.sql` gives Confirm of a People import one more argument, the fields the person who confirms can't edit, and drops the version without it. The worker entry `record_import_lost_fields` stores a field whose right ended while the import ran. The migration also replaces `tenant_guard.read_data_import(uuid, uuid)`, `tenant_guard.read_import_chunk(uuid, uuid, bigint)` and `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`, with their signatures, owners and grants unchanged.
