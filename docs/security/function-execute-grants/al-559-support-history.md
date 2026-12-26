## AL-559 support history

| Function                                 | Security | EXECUTE grantees (exact) |
| ---------------------------------------- | -------- | ------------------------ |
| `private.record_support_communication()` | DEFINER  | `postgres` (owner)       |

Migration `20270357364363_al559_support_history.sql` adds this trigger function. When a message is stored in `public.support_messages`, it writes the matching row in `public.communication_events` in the same transaction. A draft gets no row, and neither does a message that names a mail record, because the mail record writes that row. It runs as its owner, so the roles that store support messages need no right on the history tables. No role is granted EXECUTE, because a trigger function runs without it.
