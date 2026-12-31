## AL-2565 Values of a code column

| Function                                                                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.imports_deletion_rule_version()`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.read_import_option_values(uuid, uuid, uuid, integer, integer, integer, text, integer)`             | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text)`                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.draft_discard_due(public.imports_migration_imports)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_mapping_base(public.imports_migration_imports)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_option_cells(public.imports_migration_imports, integer, integer)`                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_option_choices(public.imports_migration_imports)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_option_values(uuid, uuid, uuid, uuid, integer, integer, integer, text, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)`                                  | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366747_al2565_value_choices.sql` grants Prepare holders a save against one checked cell. Only the delegated server read can return source words for a page of options, with paged pages of other spellings that count as the same value. Helpers run as the caller under tenant isolation. The rollback refuses to remove a recorded decision.
