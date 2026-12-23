## AL-3627 the card that pays a monthly gift

| Function                                                                       | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `private.record_recurring_card(uuid, uuid, uuid, timestamptz, jsonb, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_card(jsonb)`                                                | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`             | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `public.recurring_event_types()`                                               | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                       | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.apply_subscription_state(uuid, uuid, integer)`                   | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)`          | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270271040000_al3627_monthly_gift_card.sql` adds the two private card helpers and replaces the other five bodies. The replaced functions keep their signatures, marks, owners and grants. A monthly gift now stores the brand, last four digits and expiry of the card that pays it.
