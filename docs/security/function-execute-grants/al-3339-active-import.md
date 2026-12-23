## AL-3339 Active import recovery

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.read_active_import()`           | INVOKER  | `authenticated`, `postgres` (owner) |
| `tenant_guard.read_active_import(uuid)` | DEFINER  | `authenticated`                     |

Migration `20270311140000_al3339_read_active_import.sql` lets an administrator recover the batch ID for an import or reversal that occupies the selected organization's slot, including while paused. The wrapper takes no arguments. The command checks the selected staff administrator assignment and locks it with `imports.commit`, as `read_import_batch` does. It returns a null ID when the slot is free. The owner `tenant_guard` gives up its own EXECUTE grant. No table privileges change.
