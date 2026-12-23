## AL-556 delivery facts

| Function                                          | Security | EXECUTE grantees (exact) |
| ------------------------------------------------- | -------- | ------------------------ |
| `private.communication_delivery_step(text, text)` | INVOKER  | `postgres` (owner)       |
| `private.advance_mail_communication()`            | DEFINER  | `postgres` (owner)       |

Migration `20270276180000_al556_delivery_facts.sql` adds both functions. The first is the accepted rule for a delivery status: it reads no table. The second is a trigger function on `public.email_events` and `public.email_send_logs`. It carries a delivery fact to the row that the mail already has in `public.communication_events`, in the same transaction, and never inserts one. It runs as its owner, so the roles that settle mail and record provider events need no right on the history tables. No role is granted EXECUTE, because a trigger function runs without it.
