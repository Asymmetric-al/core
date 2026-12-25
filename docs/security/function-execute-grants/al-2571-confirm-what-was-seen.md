## AL-2571 confirm what was seen

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_data_import(uuid, uuid, uuid, integer)`                | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`          | DEFINER  | none (dropped)                          |

Migration `20270357386000_al2571_confirm_what_was_seen.sql` gives Confirm of a People import one more argument, the revision of the import that the page showed, and drops the version without it. The migration also replaces `private.guard_imports_migration_import()` and `tenant_guard.read_data_import(uuid, uuid)`, with their signatures, owners and grants unchanged.
