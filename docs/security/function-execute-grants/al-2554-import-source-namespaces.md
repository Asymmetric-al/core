## AL-2554 import source namespaces

| Function                                                                 | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.register_imports_source_namespace(uuid, text, text, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_imports_source_namespace(uuid, uuid)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.register_imports_source_namespace(uuid, text, text, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_imports_source_namespace(uuid, uuid)`                       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270312120000_al2554_import_source_namespaces.sql` adds the table of the sources an organization imports from, and these two human commands. Each opens with `tenant_guard.begin_human_command(<tenant>, 'imports.commit')`. Registering the same source again returns the row that exists. An ID of another organization gets the same answer as an unknown one. No worker function exists yet.
