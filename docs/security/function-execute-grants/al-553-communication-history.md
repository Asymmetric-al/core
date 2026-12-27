## AL-553 communication history

| Function                                           | Security | EXECUTE grantees (exact) |
| -------------------------------------------------- | -------- | ------------------------ |
| `private.require_communication_recipient_member()` | INVOKER  | `postgres` (owner)       |

Migration `20270268110000_al553_communication_history_tables.sql` adds this trigger function. It refuses a new `public.communication_events` row whose recipient login has no live membership in the row's organization. It runs with the writer's own rights. No role is granted EXECUTE, because a trigger function runs without it.
