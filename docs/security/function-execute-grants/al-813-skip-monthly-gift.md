## AL-813 a donor skips the next monthly gift

| Function                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text)`               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)`                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_settle_skip(uuid, uuid)`                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_skip_facts(uuid, uuid, date)`                                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_skip_invoice(uuid, uuid)`                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_terms_on(uuid, uuid, uuid, date, timestamptz)`                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.skip_recurring_gift(uuid, uuid, date, integer, text)`                        | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)`                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.claim_recurring_op(uuid, uuid, integer)`                               | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb)`                | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.skip_recurring_gift(uuid, uuid, date, integer, text)`                  | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)`                | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270312050000_al813_skip_monthly_gift.sql` adds the skip command with its `public` wrapper and the four private helpers, and replaces the other eight bodies. The replaced functions keep their signatures, marks, owners and grants. Only a signed-in donor linked to the gift can ask for a skip.
