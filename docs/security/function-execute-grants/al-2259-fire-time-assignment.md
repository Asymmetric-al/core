## AL-2259 fire-time assignment

| Function                                                     | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------ | -------- | ---------------------------------- |
| `tenant_guard.prove_live_assignment(uuid, uuid, uuid, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`      | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357377000_al2259_fire_time_assignment.sql` adds the two functions that prove a person's stored assignment again before a deferred part of a People import reads or writes. `prove_live_assignment` answers true or false for `lock_live_assignment`. `hold_import` is the gate of the three worker entries of a confirmed import, as `hold_import_plan` is for the seven of a check. The migration also replaces `hold_import_plan`, `request_data_import_plan`, `confirm_data_import`, `read_import_job`, `read_import_chunk`, `record_import_outcomes` and `private.guard_imports_migration_import()`, with their signatures, owners and grants unchanged.
