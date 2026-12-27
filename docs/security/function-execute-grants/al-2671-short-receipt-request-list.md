## Functions changed by AL-2671 (finding FR-33, the list of requested receipts stays short)

| Function                                          | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------- | -------- | ---------------------------------- |
| `private.due_receipt_requests(integer)`           | INVOKER  | `postgres` (owner)                 |
| `public.mail_delivery_sweep(integer, text, text)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366571_al2671_short_receipt_request_list.sql` replaces both functions in place. They keep their signatures, owners, marks, search paths and grants. The private function takes at most 25 turns, counting both expired and listed requests. Its sole caller, the public sweep, keeps the four existing arrays and adds the number of requests it ended in `expired_receipt_requests`. A full page of expirations lets the worker continue to the next eligible receipt.

The rollback restores the private function and the original return block of the public sweep. Both directions preserve the independent frozen mail expiry step.
