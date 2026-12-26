## AL-2311 live agent check

| Function                                                       | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.lock_live_agent(uuid, uuid, uuid, bigint, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357364365_al2311_live_agent.sql` adds the one check that an agent may use a right at this moment, for the owner it is named with. It calls `tenant_guard.lock_live_assignment`, which does not change, for the owner's half. No command calls it yet. The migration replaces no function.
