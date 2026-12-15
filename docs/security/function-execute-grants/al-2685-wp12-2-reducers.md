## AL-2685 WP12 invoice and subscription reducers

| Function                                                                           | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text)`             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_event_close(uuid, uuid, integer, jsonb)`                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_event_open(uuid, uuid, integer)`                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_gift(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_giver(uuid, uuid, text)`                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_leg(uuid, text, boolean, text)`                                 | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)`               | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                           | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.apply_payment_outcome(uuid, uuid, integer)`                          | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.apply_subscription_state(uuid, uuid, integer)`                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270232010000_wp12_reducers.sql` replaces the contract's raising bodies of the invoice reducer, the subscription reducer and staff adoption of a held invoice, and adds one branch to the payment-outcome command so an invoice's PaymentIntent is answered as handled by its invoice. The six private helpers are invoker functions that only `tenant_guard` may run. Every grant of the four replaced commands is unchanged.
