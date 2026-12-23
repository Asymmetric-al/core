## AL-554 mail history capture

| Function                              | Security | EXECUTE grantees (exact) |
| ------------------------------------- | -------- | ------------------------ |
| `private.record_mail_communication()` | DEFINER  | `postgres` (owner)       |

Migration `20270268130000_al554_record_mail_history.sql` adds this trigger function. When the mail gateway opens a record in `public.email_send_logs`, it writes the matching row in `public.communication_events` and its gift relation in the same transaction. It runs as its owner, so the roles that open mail need no right on the history tables. No role is granted EXECUTE, because a trigger function runs without it.
