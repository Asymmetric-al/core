## AL-556 delivery facts

| Function                                          | Security | EXECUTE grantees (exact) |
| ------------------------------------------------- | -------- | ------------------------ |
| `private.communication_delivery_step(text, text)` | INVOKER  | `postgres` (owner)       |
| `private.advance_mail_communication()`            | DEFINER  | `postgres` (owner)       |

Migration `20270312030000_al556_delivery_facts.sql` adds both functions. The first is the rule for a delivery status. It follows the accepted Phase 17 reducer table, adds `unknown` and `not_sent` for outcomes Core sets itself, and reads no table. The second is a trigger function on `public.email_events` and `public.email_send_logs`. It carries a delivery fact to the row that the mail already has in `public.communication_events`, in the same transaction, and never inserts one. A mail with more than one such row changes none of them. It runs as its owner, so the roles that settle mail and record provider events need no right on the history tables. No role is granted EXECUTE, because a trigger function runs without it.
