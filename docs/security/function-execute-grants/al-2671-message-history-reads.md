## AL-2671 searching the stored payment messages

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.payment_messages(uuid, text, boolean, text, uuid)`                                              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.invoice_was_not_recurring(uuid, text, boolean, text)`                                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.task_messages(uuid, uuid)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.payment_awaits_invoice(uuid, text, boolean, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.payment_of_monthly_customer(uuid, text, boolean, text)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_item_evidence(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_case_snapshot(uuid, uuid, text, boolean)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.deferred_payment_task(uuid, uuid, uuid, text)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.reduce_deferred_dispute(uuid, uuid, integer)`                                              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357366591_al2671_message_history_reads.sql` adds the first three functions and changes only how the other seven find rows. Their owners, modes and grants stay as they were.

Under row security PostgreSQL uses a condition to search an index only when its operator is leakproof. The JSON operators and the cast of a uuid to text are not, so the guard read every stored message of a payment account to find the few about one payment or one task.

- `private.payment_messages` returns the ids of the stored success and cancellation messages that carry a payment's id or name a payment request. It returns ids only. The caller then reads those messages under row security with all the conditions it had before.
- `private.invoice_was_not_recurring` answers yes or no: whether Core has already read this paid invoice as no Core monthly gift.
- `private.task_messages` returns the ids of the messages that one task links to. It runs with the caller's rights and row security.

Both definers refuse any organization but the one entered (`42501`). Four indexes, each built in a migration of its own (`20270357366587` to `20270357366590`), change no function.
