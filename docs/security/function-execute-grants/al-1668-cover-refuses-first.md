## AL-1668 who covers a Support inbox: refuse first

| Function                               | Security | EXECUTE grantees (exact)           |
| -------------------------------------- | -------- | ---------------------------------- |
| `private.support_cover(uuid, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner) |

Migration `20270357366811_al1668_cover_refuses_first.sql` replaces it with the same owner, mode and grantees. It now refuses any organization but the one entered before it reads a table. Before, that refusal came from `private.support_staff` inside its query, and only when the query plan got there.
