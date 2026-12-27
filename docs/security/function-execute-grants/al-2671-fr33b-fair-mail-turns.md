## Functions changed by AL-2671 FR33b (finding FR-33, every organization's due mail gets a turn)

| Function                                          | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------- | -------- | ---------------------------------- |
| `public.mail_delivery_sweep(integer, text, text)` | DEFINER  | `postgres` (owner), `service_role` |
| `private.due_receipt_reissues(integer)`           | INVOKER  | `postgres` (owner)                 |
| `private.due_receipt_requests(integer)`           | INVOKER  | `postgres` (owner)                 |
| `private.due_receipt_targets(integer)`            | INVOKER  | `postgres` (owner)                 |

Migration `20270357366500_al2671_fair_mail_turns.sql` replaces the four functions in place. The sweep and its three lists take the mails that are due one organization after another, oldest first within each, where they took the oldest of the whole platform. Which mails are due does not change, and no caller names an organization. Each function keeps its signature, owner, marks, search path and grants.

The rollback restores the four functions exactly as they were.
