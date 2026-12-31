## AL-2565 Remembered mappings

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.import_exact_headers(jsonb)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_option_choices(public.imports_migration_imports)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_remembered_offer(public.imports_migration_imports, public.imports_migration_mapping_versions)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_file_values(uuid, uuid, uuid, uuid, uuid, text, integer, integer)`                        | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.remember_import_mapping(public.imports_migration_imports, uuid, uuid, integer, jsonb, jsonb, jsonb)`  | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366748_al2565_remembered_mappings.sql` records the selected source, ordered headings, field keys and stable option IDs through the existing Prepare commands. A later import inherits choices only on confirmation of the exact offered version, and then every choice up to it. A cell that is left out, or one longer than 256 characters, is never stored there. The two tables grant only SELECT and INSERT to tenant_guard and apply the tenant policy to both.
