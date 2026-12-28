## Functions changed by AL-2671 (finding FR-33, the list of requested receipts stays short)

| Function                                          | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------- | -------- | ---------------------------------- |
| `private.due_receipt_requests(integer)`           | INVOKER  | `postgres` (owner)                 |
| `private.receipt_request_page(integer)`           | INVOKER  | `postgres` (owner)                 |
| `public.mail_delivery_sweep(integer, text, text)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366571_al2671_short_receipt_request_list.sql` leaves `private.due_receipt_requests` unchanged. A sweep that started before the migration still gets an array from that function. The new sweep calls `private.receipt_request_page`, which takes at most 25 turns, counting both expired and listed requests. The public result keeps the four existing arrays and adds the number of requests it ended in `expired_receipt_requests`. A full page of expirations lets the worker continue to the next eligible receipt.

The rollback restores the original return block of the public sweep and removes the new private function. A sweep already in progress that finds the new function gone uses the original list with a limit of 25 and reports zero known expirations. Both directions preserve the independent frozen mail expiry step.
