## AL-2571 confirm what was seen

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.confirm_data_import(uuid, uuid, uuid, integer, integer)`       | INVOKER  | `postgres` (owner)                      |
| `public.confirm_data_import(uuid, uuid, uuid, integer)`                | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)`          | DEFINER  | none (dropped)                          |
| `tenant_guard.count_import_people(public.imports_migration_imports)`   | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366632_al2571_confirm_what_was_seen.sql` gives Confirm of a People import one more argument, the revision of the import that the page showed, and drops the version without it. The migration also replaces `private.guard_imports_migration_import()` and `tenant_guard.read_data_import(uuid, uuid)`, with their signatures, owners and grants unchanged. The new `tenant_guard.count_import_people` counts the people, not the rows, that an import adds and updates, for the words on Confirm.
