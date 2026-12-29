## AL-620: an import adds a person only with its batch in hand

| Function                                                                                              | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])`             | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])`                             | INVOKER  | `postgres` (owner)                     |
| `tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])`                       | DEFINER  | `tenant_guard` (owner)                 |

Migration `20270357468700_al620_shared_mailbox_import.sql` adds the worker entry `write_imported_person`, anchored on the dispatch request. It calls `hold_import_write` first and `create_imported_person` only when the batch is held, in one transaction. The service role loses both `create_imported_person` entries, because they can't tell which worker holds the batch. The rollback gives both grants back.
