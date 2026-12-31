## AL-2565 Manage remembered mappings

| Function                                                                                 | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_remembered_mapping()`                                                     | INVOKER  | `postgres` (owner)                      |
| `public.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_remembered_mappings(uuid, integer, integer, text)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_remembered_mappings(uuid, integer, integer, text)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366754_al2565_manage_mappings.sql` limits listing to View and checks all three Manage rights in the acting assignment before any change. The update guard allows a new name or a final retirement date. The append-only activity record identifies the person, operation and version without storing names or cell values.
