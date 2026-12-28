## AL-2560 columns step

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)`       | INVOKER  | `postgres` (owner)                      |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`              | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)`        | DEFINER  | none (dropped)                          |
| `public.record_import_lost_fields(uuid, bigint, jsonb, jsonb)`                         | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb)`             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.count_data_import_people(uuid, uuid, jsonb)`                                   | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.count_data_import_people(uuid, uuid, jsonb)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.import_fields_of_kinds(jsonb, text[])`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_row_restrictions(jsonb, jsonb)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_folded_text(text)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])`  | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357460300_al2560_columns_step.sql` gives Confirm of a People import one more argument, the fields the person who confirms can't edit, and drops the version without it. `count_data_import_people` tells the person who confirms how many people the import can write without those fields. Only the owner can execute the public Confirm and count wrappers until the member permissions exist. Rollback keeps the earlier Confirm wrapper closed. The worker entry `record_import_lost_fields` records the finished rows and the field whose right ended in one transaction. The migration also replaces `tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer)`, `tenant_guard.read_data_import(uuid, uuid)`, `tenant_guard.read_import_chunk(uuid, uuid, bigint)` and `tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)`, with their signatures, owners and grants unchanged, and so `tenant_guard.count_import_people(public.imports_migration_imports)`.
