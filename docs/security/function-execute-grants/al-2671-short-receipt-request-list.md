## Functions changed by AL-2671 (finding FR-33, the list of requested receipts stays short)

| Function                                | Security | EXECUTE grantees (exact) |
| --------------------------------------- | -------- | ------------------------ |
| `private.due_receipt_requests(integer)` | INVOKER  | `postgres` (owner)       |

Migration `20270357366571_al2671_short_receipt_request_list.sql` replaces the function in place. It lists at most 25 requests, whatever number it is asked for. It keeps its signature, owner, marks, search path and grants. Only `public.mail_delivery_sweep(integer, text, text)` calls it.

The rollback restores the function exactly as it was.
