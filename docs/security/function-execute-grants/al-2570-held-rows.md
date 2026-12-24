## AL-2570 held rows

| Function                                                          | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`         | DEFINER  | `tenant_guard` (owner), `service_role` |
| `private.guard_imports_migration_held_row()`                      | INVOKER  | `postgres` (owner)                     |

Migration `20270357363180_al2570_held_rows.sql` adds the server-only record of each file row an import check holds for review. Two worker entries are replaced with their signatures, owners and grants unchanged. `read_import_plan_chunk` also returns which file, version of the columns and revisions of the fields the stored plan was made from. `record_import_plan_rows` now takes the record a held row matches and writes it in the transaction that stores the row as held. The trigger function is called by its triggers only. It lets a record start only as held, keeps every other field as it was, and lets the state move only while its plan is the confirmed plan of the import.
