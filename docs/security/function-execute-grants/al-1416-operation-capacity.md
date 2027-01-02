## AL-1416 Version of the limits in the record of an operation

| Function                          | Security | EXECUTE grantees (exact) |
| --------------------------------- | -------- | ------------------------ |
| `private.fill_database_profile()` | INVOKER  | `postgres` (owner)       |

Migration `20270357366969_al1416_operation_capacity.sql` adds one trigger function. It writes the version of the website limits into eight kinds of audit rows, into the preparation of a large move and into the receipt of an upload. It runs as the role that writes the record and reads only the catalog. The migration also adds one assignment each to `public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb)` and `public.finish_media_purge_run(uuid,text,jsonb,text)`. Their mode (DEFINER) and grants (`postgres` as owner, `service_role`) do not change.
